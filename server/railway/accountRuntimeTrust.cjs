"use strict";
// Explicit A2 candidate only. No environment, credential or provider access.
const {createPrivacyAuthAdapters}=require("../privacy/provenanceRetentionDeletionAuth.cjs");
const {createStagingEntitlementVerifier}=require("../ai/stagingEntitlement.cjs");
const PROJECT="reflect-ai-staging";
const APP_ID="1:599679789981:web:d4d8743dbff0fe40af1d74";
const ORIGIN="https://reflect-ai-staging.web.app";
function createAccountRuntimeTrust({locallyEnabled=false,projectId,appId,origin,db,auth,appCheck,clock=Date.now,durableOwnerUid}={}){
 if(typeof locallyEnabled!=="boolean") throw Error("unsafe-runtime-trust");
 if(!locallyEnabled)return null;
 if(projectId!==PROJECT||appId!==APP_ID||origin!==ORIGIN||
    !auth?.app||auth.app!==appCheck?.app||db?.projectId!==projectId||
    typeof clock!=="function")throw Error("unsafe-runtime-trust");
 const privacy=createPrivacyAuthAdapters({db,projectId,auth,appCheck,clock});
 const authorizeAccount=createStagingEntitlementVerifier({
   db,projectId,clock,getUser:uid=>auth.getUser(uid),accountFenceEnabled:true,durableOwnerUid
 });
 return Object.freeze({
   verifyAuth:privacy.verifyAuth,verifyAppCheck:privacy.verifyAppCheck,
   authorizeAccount,authorizePrivacyAccount:privacy.authorizeAccount
 });
}
module.exports={createAccountRuntimeTrust};
