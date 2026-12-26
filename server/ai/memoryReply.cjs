"use strict";

/**
 * M3d.2b — exact owner-approved history egress, STAGING ONLY.
 *
 * Dedicated to ONE saved session and a ONE-TIME new user turn. No browser
 * may supply transcript/excerpts, prompt, UID, model or provider configuration.
 * The independent Railway gate starts OFF. This module does NOT register any
 * route itself; the existing single-message endpoint remains unchanged.
 *
 * Workflow:
 *   verified signed owner request -> explicit second history approval ->
 *   persisted current user turn + scoped grant + exact preview digest ->
 *   immutable attempt claim -> budget reserve including trusted excerpt bytes ->
 *   provider-start receipt -> FINAL fresh grant + digest/session recheck ->
 *   exactly one xAI invocation -> atomic reply/receipt commit -> budget finish.
 *
 * Unknown provider outcomes are potentially billable and NEVER auto-retried.
 */
const { PolicyError, validateRequest, assertOrdinaryFootprint } = require("./policy.cjs");
const { NO_DISPATCH_SETTLEMENT } = require("./xaiCost.cjs");
const { createHostedBudget, MAX_MESSAGE_BYTES } = require("./hostedBudget.cjs");
const { createAiTurnRecovery } = require("./aiTurnRecovery.cjs");
const { createSessionMemoryAdapter } = require("./sessionMemory.cjs");
const { createXaiProviderAdapter, hasTransportBoundary, prepareXaiRequest } = require("./xaiProviderAdapter.cjs");
const { readOwnerSettings, settingsForCommittedTurn, createProviderOwnerCheck, createAdmittedExecution } =
  require("./hostedHandler.cjs");
const { VERSION } = require("./interactionContract.cjs");
const { PROJECT_ID } = require("../privacy/contextConsent.cjs");
const { contextWindow, normalizeOrdinaryCoverage } = require("./contextLevels.cjs");

const APP_ID = "1:599679789981:web:d4d8743dbff0fe40af1d74";
const RESOURCE = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST = /^[A-Za-z0-9_-]{12,80}$/;
const GRANT = /^[A-Za-z0-9_-]{16,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const KEYS = Object.freeze([
  "requestId", "message", "consent", "sessionId", "sourceTurnId",
  "grantId", "approvedDigest", "externalHistoryApproved"
]);
const plain = value => Boolean(value) && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const fail = code => { throw new PolicyError(code); };

function validateMemoryReplyPayload(data, {allowCurrentSession=false}={}) {
  if(allowCurrentSession===true&&plain(data)&&data.currentSessionContext===true){
    const retry=data.retryConfirmed===true;
    const keys=retry?"consent,contextLevel,currentSessionContext,message,requestId,retryConfirmed,sessionId,sourceTurnId":
      "consent,contextLevel,currentSessionContext,message,requestId,sessionId,sourceTurnId";
    if(Object.keys(data).sort().join(",")!==keys||!REQUEST.test(data.requestId||"")||
       !RESOURCE.test(data.sessionId||"")||typeof data.sourceTurnId!=="string"||
       (retry?(!/^user-[A-Za-z0-9_-]{12,80}$/.test(data.sourceTurnId)||data.sourceTurnId==="user-"+data.requestId):
        data.sourceTurnId!=="user-"+data.requestId)||
       typeof data.message!=="string"||!data.message.trim()||data.message!==data.message.trim()||
       Buffer.byteLength(data.message,"utf8")>MAX_MESSAGE_BYTES||typeof data.contextLevel!=="string")
      fail("invalid-argument");
    contextWindow(data.contextLevel);
    return Object.freeze({base:{requestId:data.requestId,message:data.message,consent:data.consent},
      sessionId:data.sessionId,sourceTurnId:data.sourceTurnId,currentSessionContext:true,
      contextLevel:data.contextLevel,...(retry?{retryConfirmed:true}:{})});
  }
  if (!plain(data) || !(Object.keys(data).length === KEYS.length ||
      (Object.keys(data).length === KEYS.length + 1 &&
       Object.hasOwn(data, "contextLevel"))) ||
      !KEYS.every(key => Object.hasOwn(data, key)) ||
      !REQUEST.test(data.requestId || "") ||
      !RESOURCE.test(data.sessionId || "") ||
      data.sourceTurnId !== "user-" + data.requestId ||
      !GRANT.test(data.grantId || "") ||
      !SHA256.test(data.approvedDigest || "") ||
      data.externalHistoryApproved !== true ||
      typeof data.message !== "string" ||
      data.message !== data.message.trim() ||
      !data.message.trim() ||
      Buffer.byteLength(data.message, "utf8") > MAX_MESSAGE_BYTES) {
    fail("invalid-argument");
  }
  contextWindow(data.contextLevel); // Reject missing/malformed new-level impersonation.
  // Legacy single-message consent is REQUIRED, not a substitute for separate
  // explicit history approval. validateRequest() verifies the exact schema.
  return Object.freeze({
    base: { requestId: data.requestId, message: data.message, consent: data.consent },
    sessionId: data.sessionId, sourceTurnId: data.sourceTurnId,
    grantId: data.grantId, approvedDigest: data.approvedDigest,
    ...(data.contextLevel === undefined ? {} : { contextLevel: data.contextLevel })
  });
}

/** Shared core is dependency-injected for isolated, non-billable fixtures. */
function createMemoryReplyExecutor({
  budget, recovery, memory, adapter, readSettings, clock = Date.now,
  appId = APP_ID, evidenceV2Enabled = false, requireOwnerActive = null, admitted = null,
  requireKnownSettlement = false, allowCurrentSession = false, requireRuntimeEnabled = false
}) {
  if (!budget || typeof budget.reserve !== "function" ||
      typeof budget.finish !== "function" ||
      !recovery || typeof recovery.claim !== "function" ||
      typeof recovery.providerStarted !== "function" ||
      typeof recovery.persistReply !== "function" ||
      typeof recovery.finishFailed !== "function" ||
      !memory || typeof memory.authorize !== "function" ||
      !adapter || typeof adapter.invoke !== "function" ||
      typeof readSettings !== "function" ||
      typeof clock !== "function" || appId !== APP_ID ||
      typeof evidenceV2Enabled !== "boolean" ||
      (requireOwnerActive !== null && typeof requireOwnerActive !== "function") ||
      typeof requireRuntimeEnabled !== "boolean" ||
      (requireRuntimeEnabled&&(typeof memory.authorizeEgress!=="function"||!requireOwnerActive||!hasTransportBoundary(adapter))) ||
      (admitted !== null && typeof admitted !== "function") ||
      typeof requireKnownSettlement !== "boolean" || (requireKnownSettlement && !admitted) ||
      typeof allowCurrentSession !== "boolean" ||
      (allowCurrentSession && (!requireKnownSettlement || !requireOwnerActive ||
        typeof memory.authorizeCommit!=="function" || typeof memory.authorizeDelivery!=="function" || !hasTransportBoundary(adapter)))) {
    fail("unsafe-environment");
  }

  async function execute(request,lifecycle) {
    const uid = request?.auth?.uid;
    if (typeof uid !== "string" || !RESOURCE.test(uid) ||
        request?.app?.appId !== APP_ID ||
        request?.app?.alreadyConsumed !== false) fail("unauthenticated");
    const envelope = validateMemoryReplyPayload(request.data,{allowCurrentSession});
    const input = validateRequest(envelope.base, {
      uid, appCheckVerified: true
    });
    // The client must have saved its exact user turn before this request.
    // Explicit ordinary recovery may reuse only the latest committed source;
    // the transactional recovery gate must authorize the fresh attempt.
    let target = Object.freeze({
      principal: { uid, projectId: PROJECT_ID, appCheckVerified: true },
      sourceId: envelope.sessionId, grantId: envelope.grantId,
      requestId: input.requestId, message: input.message,
      approvedDigest: envelope.approvedDigest,
      ...(envelope.currentSessionContext===true?{currentSessionContext:true}:{}),
      ...(envelope.retryConfirmed===true?{sourceTurnId:envelope.sourceTurnId}:{}),
      ...(envelope.contextLevel === undefined ? {} : { contextLevel: envelope.contextLevel })
    });

    // First private read: reject uncommitted/foreign/stale/revoked or modified
    // content BEFORE claiming attempt and money budget.
    let checked = await memory.authorize(target);
    // Bind the exact server-selected snapshot on every later read, without
    // requiring a user to precompute or manually approve a digest.
    if(envelope.currentSessionContext===true){
      if(!SHA256.test(checked?.approvalDigest||""))fail("permission-denied");
      target=Object.freeze({...target,approvedDigest:checked.approvalDigest});
    }
    let attempt = null;
    try {
      attempt = await recovery.claim({
        uid, sessionId: envelope.sessionId,
        sourceTurnId: envelope.sourceTurnId,
        requestId: input.requestId, message: input.message,
        retryConfirmed: envelope.retryConfirmed===true, collectEvidence: evidenceV2Enabled,
        expectedContextMode: envelope.currentSessionContext===true?"current-session":"consented-session"
      });
    } catch (error) {
      throw error;
    }

    let reserved = false, providerAttempted = false, budgetClosed = false;
    let observedCharge = null, observedUsage = null;
    try {
      // Both memory routes measure the complete request before reservation.
      // Only ordinary context may adapt; explicit approval binds exact bytes.
      const settings=settingsForCommittedTurn(await readSettings(uid),attempt);
      const prepare=context=>prepareXaiRequest(input.message,settings,{
        sourceId:envelope.sessionId,requestId:input.requestId,authorizedContext:context,
        ...(envelope.retryConfirmed===true?{sourceTurnId:envelope.sourceTurnId}:{})
      },evidenceV2Enabled);
      let prepared=prepare(checked);
      if(envelope.currentSessionContext===true){
        try{assertOrdinaryFootprint(prepared.footprint);}
        catch(error){
          if(!(error instanceof PolicyError)||error.code!=="context-capacity-exceeded")throw error;
          // Re-select from the exact initial, still-authorized session
          // snapshot. Fit is pure, server-owned and reused on every recheck.
          const fitsOrdinaryContext=context=>{
            try{assertOrdinaryFootprint(prepare(context).footprint);return true;}
            catch(e){if(e instanceof PolicyError&&e.code==="context-capacity-exceeded")return false;throw e;}
          };
          const fitTarget=Object.freeze({...target,initialDigest:target.approvedDigest,
            approvedDigest:undefined,fitsOrdinaryContext});
          checked=await memory.authorize(fitTarget);
          if(!SHA256.test(checked?.approvalDigest||""))fail("permission-denied");
          target=Object.freeze({...fitTarget,approvedDigest:checked.approvalDigest});
          prepared=prepare(checked);
          assertOrdinaryFootprint(prepared.footprint);
        }
      }
      // Reject drift before reserving another request; current consent and
      // exact source still need all normal subsequent authorization checks.
      recovery.assertPreparedRetry?.(attempt,hasTransportBoundary(adapter)?prepared:null);
      await budget.reserve({
        uid, requestId: input.requestId, message: input.message,
        nowMs: clock(), structured: true,
        trustedContextBytes: checked.totalBytes,
        assembledRequestFootprint:prepared.footprint,
        contextMode:envelope.currentSessionContext===true?"current-session":"consented-session"
      });
      reserved = true;

      // Reserve and receipt are owned by the server. Mark potentially billable
      // BEFORE egress, so a crash/timeout cannot authorize a silent retry.
      await recovery.providerStarted(attempt,hasTransportBoundary(adapter) ? prepared : null);
      // Last privileged read immediately before adapter.invoke: session
      // content, current turn, source owner and grant must still match.
      checked = await memory.authorize(target);
      const preciseDispatch=hasTransportBoundary(adapter);
      providerAttempted = !preciseDispatch;
      // Unknown/injected adapters cannot certify that transport was never invoked.
      if(!preciseDispatch)lifecycle?.markDispatched();
      const reauthorizeContext=hasTransportBoundary(adapter)?async()=>{
        // Hosted: the exact approved digest and runtime flag are checked
        // in one transaction; do not repeat the non-atomic preview reads.
        if(requireRuntimeEnabled)return memory.authorizeEgress(target);
        const latest=await memory.authorize(target);
        // Never send a newly generated excerpt bundle in place of the exact
        // approved one. The existing digest covers the selected bytes.
        if(latest.approvalDigest!==checked.approvalDigest||
           latest.sourceId!==checked.sourceId||latest.requestId!==checked.requestId||latest.sourceTurnId!==checked.sourceTurnId||
           latest.totalBytes!==checked.totalBytes||
           JSON.stringify(latest.turns)!==JSON.stringify(checked.turns))fail("permission-denied");
        return true;
      }:null;
      const reply = await adapter.invoke(input.message, settings, {
        sourceId: envelope.sessionId, requestId: input.requestId,
        authorizedContext: checked,
        ...(envelope.retryConfirmed===true?{sourceTurnId:envelope.sourceTurnId}:{})
      }, evidenceV2Enabled ? {
        sourceTurnId: attempt.sourceTurnId, evidence: attempt.evidenceSnapshot
      } : null, requireOwnerActive ? uid : undefined,
      preciseDispatch ? ()=>{providerAttempted=true;lifecycle?.markDispatched();} : null,
      reauthorizeContext,prepared.bodySha256,hasTransportBoundary(adapter)?receipt=>{
        observedCharge=receipt.actualUsdTicks;observedUsage=receipt.actualUsage;
      }:null);
      // A validated provider receipt is independent of local persistence or delivery.
      observedCharge=reply.actualUsdTicks ?? null;
      observedUsage=reply.usage ?? null;
      if(!requireKnownSettlement)lifecycle?.markCompleted();
      // Reply and attempt receipt commit together BEFORE a public HTTP 200.
      const coverage=envelope.currentSessionContext===true
        ? normalizeOrdinaryCoverage(checked.coverage,checked.turns.length):null;
      if(envelope.currentSessionContext===true&&!coverage)fail("permission-denied");
      if(checked.goalInstructor&&reply.goalInstructorVersion!==checked.goalInstructor.version)fail("invalid-provider-response");
      if(!checked.goalInstructor&&reply.goalInstructorVersion!==undefined)fail("invalid-provider-response");
      await recovery.persistReply(attempt, reply,
        typeof memory.authorizeCommit==="function"?(tx,stored)=>memory.authorizeCommit(tx,target,stored):null,coverage,
        preciseDispatch ? prepared : null);
      // The previously reserved budget remains held if closeout fails.
      try {
        await budget.finish({
          uid, requestId: input.requestId, status: "completed",
          nowMs: clock(), actualUsdTicks: observedCharge,
          actualUsage:observedUsage
        });
        budgetClosed=true;
      } catch { /* Never grant another attempt on ambiguous closeout. */ }
      if(requireOwnerActive) await requireOwnerActive(uid);
      if(typeof memory.authorizeDelivery==="function"&&
         await memory.authorizeDelivery(target,reply.text)!==true)fail("permission-denied");
      return Object.freeze({
        text: reply.text,
        ...(reply.interaction ? {
          interaction: reply.interaction,
          promptVersion: reply.interaction.version
        } : {}),
        model: reply.model, actualUsdTicks: reply.actualUsdTicks,
        estimatedUsd: reply.estimatedUsdFromPublishedRates,
        persistedByServer: true, sourceTurnId: attempt.sourceTurnId,
        ...(reply.goalInstructorVersion==="reflect.goal-instructor.v1"?{goalInstructorVersion:reply.goalInstructorVersion}:{}),
        ...(envelope.retryConfirmed===true?{requestId:input.requestId}:{}),
        historyUsed: true, excerptCount: checked.turns.length,
        ...(coverage?{contextCoverage:coverage}:{})
      });
    } catch (error) {
      // Even if the receipt was already marked as potentially billable,
      // pre-egress failures are marked as such when no adapter invocation
      // was attempted. A real upstream timeout remains billable/unknown.
      try {
        await recovery.finishFailed(attempt, {
          beforeProvider: !providerAttempted, error
        });
      } catch { /* Keep unknown receipt locked. */ }
      if (reserved && !budgetClosed) {
        try {
          await budget.finish({
            uid, requestId: input.requestId, status: "failed", nowMs: clock(),
            ...(!providerAttempted?NO_DISPATCH_SETTLEMENT:{actualUsdTicks:observedCharge,actualUsage:observedUsage})
          });
          budgetClosed=true;
        } catch { /* Full reservation is retained. */ }
      }
      if (error instanceof PolicyError) throw error;
      fail("unavailable");
    } finally {
      if(requireKnownSettlement&&budgetClosed&&observedCharge!==null)lifecycle?.markCompleted();
    }
  }
  return async function handleMemoryReply(request){
    if(!admitted)return execute(request);
    if(!request?.auth?.uid||request.app?.appId!==APP_ID||request.app?.alreadyConsumed!==false)fail("unauthenticated");
    return admitted(request.auth.uid,lifecycle=>execute(request,lifecycle));
  };
}

function createMemoryReplyHandler({
  db, projectId, appId, readSecret, transport, consentStore, requireRuntimeEnabled = false,
  clock = Date.now, evidenceV2Enabled = false, accountFenceEnabled = false, provenance = null, syntheticScope = null,
  requireKnownSettlement = syntheticScope !== null, allowCurrentSession = false
}) {
  if (projectId !== PROJECT_ID || appId !== APP_ID ||
      typeof evidenceV2Enabled !== "boolean" ||
      !db || !consentStore || typeof consentStore.check !== "function" ||
      typeof readSecret !== "function" ||
      typeof transport !== "function") fail("unsafe-environment");
  if(typeof requireRuntimeEnabled!=="boolean"||(requireRuntimeEnabled&&!accountFenceEnabled))fail("unsafe-environment");
  if(typeof accountFenceEnabled!=="boolean" || typeof requireKnownSettlement!=="boolean" ||
     typeof allowCurrentSession!=="boolean" || (allowCurrentSession&&(!accountFenceEnabled||!requireKnownSettlement||syntheticScope!==null)) ||
     (syntheticScope!==null&&!requireKnownSettlement) || (requireKnownSettlement&&!accountFenceEnabled)) fail("unsafe-environment");
  if(accountFenceEnabled){
    const {createContextConsentStore}=require("../privacy/contextConsent.cjs");
    consentStore=createContextConsentStore({db,projectId,clock,accountFenceEnabled:true});
  }
  // The actual handler must have the transactional consent dependency.
  // Injected executor-only fixtures remain separate from runtime wiring.
  if(typeof consentStore.checkInTransaction!=="function")fail("unsafe-environment");
  const requireOwnerActive=createProviderOwnerCheck({db,projectId,accountFenceEnabled});
  return createMemoryReplyExecutor({
    budget: createHostedBudget(db, projectId, {accountFenceEnabled}),
    recovery: createAiTurnRecovery({ db, projectId, clock, accountFenceEnabled, provenance }),
    memory: createSessionMemoryAdapter({ db, consentStore, projectId, accountFenceEnabled, allowCurrentSession }),
    adapter: createXaiProviderAdapter({
      readSecret, transport, timeoutMs: 20000, evidenceV2Enabled, requireOwnerActive, syntheticScope, clock
    }),
    readSettings: uid => readOwnerSettings(db, uid, {projectId,accountFenceEnabled}),
    clock, appId, evidenceV2Enabled, requireOwnerActive,
    requireKnownSettlement, allowCurrentSession, requireRuntimeEnabled,
    admitted:createAdmittedExecution({db,projectId,accountFenceEnabled,clock,exclusive:requireKnownSettlement})
  });
}

module.exports = {
  APP_ID, validateMemoryReplyPayload,
  createMemoryReplyExecutor, createMemoryReplyHandler
};
