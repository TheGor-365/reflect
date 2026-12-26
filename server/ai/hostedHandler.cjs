"use strict";

/**
 * Provider-neutral trust boundary for a Firebase v2 onCall request.
 * The Firebase SDK verifies Auth + signed App Check before reaching this
 * function; the hosted wrapper validates exact app ID and project.
 * Neither a transcript nor profile is loaded from Firestore.
 */
const { PolicyError, validateRequest, CONSENT_VERSION } = require("./policy.cjs");
const { NO_DISPATCH_SETTLEMENT } = require("./xaiCost.cjs");
const { createXaiProviderAdapter, prepareXaiRequest } = require("./xaiProviderAdapter.cjs");
const { createHostedBudget, MAX_MESSAGE_BYTES } = require("./hostedBudget.cjs");
const { VERSION, normalizeSettings } = require("./interactionContract.cjs");
const { modePolicy } = require("./interactionModes.cjs");
const { createAiTurnRecovery, validateAttemptPayload } =
  require("./aiTurnRecovery.cjs");

async function readOwnerSettings(db, uid, {projectId, accountFenceEnabled=false}={}) {
  // The protected path must never convert revocation or storage failure
  // into legacy default preferences.
  if(typeof accountFenceEnabled!=="boolean")throw new PolicyError("unsafe-environment");
  if(accountFenceEnabled){
    const {createAccountRevocationFence}=require("../privacy/accountRevocationFence.cjs");
    const fence=createAccountRevocationFence({db,projectId,locallyEnabled:true});
    if(typeof db.runTransaction!=="function")throw new PolicyError("unsafe-environment");
    try{
      return await db.runTransaction(async tx=>{
        await fence.requireActive(tx,uid);
        const snap=await tx.get(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/aiSettings/preferences"));
        if(snap?.exists!==true&&snap?.exists!==false)throw Error("invalid-snapshot");
        return snap.exists?(snap.data()||{}):{};
      });
    }catch(error){
      throw new PolicyError(error?.message==="account-revoked"?"permission-denied":"unavailable");
    }
  }
  try {
    // Historical staging namespace, deliberately never reads another UID.
    const snap = await db.collection("artifacts").doc("reflect-8fdc8")
      .collection("users").doc(uid).collection("aiSettings")
      .doc("preferences").get();
    // Preserve the raw versioned document: buildRequest performs the ONE
    // fail-closed normalization immediately before constructing the prompt.
    // Normalizing here stripped schemaVersion, causing a second pass to reset
    // valid owner preferences to defaults (tone, depth and recommendations).
    return snap.exists ? (snap.data() || {}) : {};
  } catch {
    // Invalid/unavailable preferences fail closed to no recommendations.
    // A missing/unavailable document must still use structured V1 with its
    // conservative defaults; null would silently switch the adapter to legacy.
    return {};
  }
}

const fail = code => { throw new PolicyError(code); };

/**
 * An explicitly selected mode is bound to the already committed user turn
 * by the server's private receipt transaction. The owner profile remains
 * the default for legacy turns. A corrupted preferences document fails
 * closed to conservative V1 settings without overriding the chosen mode.
 */
function settingsForCommittedTurn(raw, attempt) {
  const selected = attempt?.interactionMode;
  // The account's Auto preference is committed by the supported composer
  // as the turn sentinel. Old unmarked turns cannot acquire Auto later.
  // Normalize other valid account settings even when the preference is Auto.
  const rawAuto=raw?.interactionMode==="auto";
  if(rawAuto)raw={...raw,interactionMode:"reflection"};
  if(raw&&Object.hasOwn(raw,"committedAutoMode")){
    const {committedAutoMode,...clean}=raw;raw=clean;
  }
  if (selected === undefined) return raw;
  if (selected !== "auto" && !modePolicy(selected)) fail("invalid-session-history");
  const normalized = normalizeSettings(raw);
  return {
    schemaVersion: 1, ...normalized,
    autoSaveRecommendations: false,
    interactionMode: selected === "auto" ? normalized.interactionMode : selected,
    ...(selected === "auto" ? {committedAutoMode:true} : {})
  };
}
// Trusted server-only callback for adapter checks. Never accepts a request-supplied DB or UID.
function createProviderOwnerCheck({db,projectId,accountFenceEnabled=false}){
  if(typeof accountFenceEnabled!=="boolean")fail("unsafe-environment");
  if(!accountFenceEnabled)return null;
  const {createAccountRevocationFence}=require("../privacy/accountRevocationFence.cjs");
  const fence=createAccountRevocationFence({db,projectId,locallyEnabled:true});
  if(typeof db.runTransaction!=="function")fail("unsafe-environment");
  return async uid=>{
    try{await db.runTransaction(tx=>fence.requireActive(tx,uid));return true;}
    catch(error){fail(error?.message==="account-revoked"?"permission-denied":"unavailable");}
  };
}
// Keep the durable ticket until local execution settles. Ambiguous provider
// failures retain the ticket for reconciliation; never infer remote completion.
function createAdmittedExecution({db,projectId,accountFenceEnabled=false,clock=Date.now,exclusive=false}){
  if(typeof exclusive!=="boolean"||(exclusive&&!accountFenceEnabled))fail("unsafe-environment");
  if(!accountFenceEnabled)return null;
  const {createProviderAdmission}=require("../privacy/providerAdmission.cjs");
  const admission=createProviderAdmission({db,projectId,locallyEnabled:true,clock});
  return async(uid,work)=>{
    let ticket;
    try{ticket=await admission.admit(uid,{exclusive});}
    catch(error){fail(error?.message==="account-revoked"?"permission-denied":"unavailable");}
    let dispatched=false,completed=false;
    const lifecycle={markDispatched(){dispatched=true;},markCompleted(){completed=true;}};
    try{return await work(lifecycle);}
    finally{
      if(!dispatched||completed){
        try{if(await admission.release(ticket)!==true)fail("unavailable");}
        catch{fail("unavailable");}
      }
    }
  };
}
function createHostedHandler({
  db, projectId, appId, readSecret, transport, requireRuntimeEnabled = false, clock = Date.now,
  interactionEnabled = false, attemptRecoveryEnabled = false,
  evidenceV2Enabled = false, accountFenceEnabled = false, provenance = null, syntheticScope = null,
  requireKnownSettlement = syntheticScope !== null
}) {
  if (!appId || typeof appId !== "string" ||
      !/^1:[0-9]+:web:[A-Za-z0-9]+$/.test(appId) ||
      typeof readSecret !== "function" ||
      typeof transport !== "function" ||
      typeof clock !== "function" ||
      typeof evidenceV2Enabled !== "boolean" ||
      typeof requireRuntimeEnabled !== "boolean" ||
      (requireRuntimeEnabled&&(!attemptRecoveryEnabled||!accountFenceEnabled)) ||
      (evidenceV2Enabled && (!interactionEnabled || !attemptRecoveryEnabled))) {
    fail("unsafe-environment");
  }
  if(provenance !== null && (!attemptRecoveryEnabled || !interactionEnabled)) fail("unsafe-environment");
  if(accountFenceEnabled && !attemptRecoveryEnabled) fail("unsafe-environment");
  const budget = createHostedBudget(db, projectId, {accountFenceEnabled});
  const recovery = attemptRecoveryEnabled
    ? createAiTurnRecovery({ db, projectId, clock, accountFenceEnabled, provenance }) : null;
  const requireOwnerActive=createProviderOwnerCheck({db,projectId,accountFenceEnabled});
  const adapter = createXaiProviderAdapter({
    readSecret, transport, timeoutMs: 20000, evidenceV2Enabled, requireOwnerActive, syntheticScope, clock
  });
  if(typeof requireKnownSettlement!=="boolean" ||
      (syntheticScope!==null&&!requireKnownSettlement) ||
      (requireKnownSettlement&&!accountFenceEnabled)) fail("unsafe-environment");
  const admitted=createAdmittedExecution({db,projectId,accountFenceEnabled,clock,exclusive:requireKnownSettlement});
  async function execute(request,lifecycle) {
    if (!request?.auth?.uid ||
        request.app?.appId !== appId ||
        request.app?.alreadyConsumed === true) {
      fail("unauthenticated");
    }
    const envelope = recovery ? validateAttemptPayload(request.data) : null;
    const input = validateRequest(envelope ? envelope.base : request.data, {
      uid: request.auth.uid, appCheckVerified: true
    });
    if (Buffer.byteLength(input.message, "utf8") > MAX_MESSAGE_BYTES) {
      fail("invalid-argument");
    }
    const nowMs = clock();
    const attempt = recovery ? await recovery.claim({
      uid: input.uid, sessionId: envelope.sessionId,
      sourceTurnId: envelope.sourceTurnId,
      requestId: input.requestId, message: input.message,
      retryConfirmed: envelope.retryConfirmed,
      collectEvidence: evidenceV2Enabled, expectedContextMode: "single-message"
    }) : null;
    let settings,prepared;
    try {
      settings=interactionEnabled
        ? settingsForCommittedTurn(await readOwnerSettings(db,input.uid,{projectId,accountFenceEnabled}),attempt)
        : null;
      prepared=prepareXaiRequest(input.message,settings,null,evidenceV2Enabled);
      recovery?.assertPreparedRetry?.(attempt,interactionEnabled?prepared:null);
      await budget.reserve({
        uid: input.uid, requestId: input.requestId,
        message: input.message, nowMs, structured: interactionEnabled,
        assembledRequestFootprint:prepared.footprint,contextMode:"single-message"
      });
    } catch (error) {
      if (recovery) {
        try { await recovery.finishFailed(attempt, { beforeProvider: true, error }); }
        catch { /* provider was never invoked; remain conservatively locked */ }
      }
      throw error;
    }
    let observedCharge=null, observedUsage=null, budgetClosed=false;
    let providerAttempted=false;
    try {
      // If the private receipt cannot be marked "potentially billable",
      // fail BEFORE contacting xAI. No silent automatic provider retry.
      if (recovery) await recovery.providerStarted(attempt,interactionEnabled ? prepared : null);
      // This concrete adapter synchronously marks the transport boundary
      // even in legacy unfenced mode; this does not grant owner authorization.
      const value = await adapter.invoke(input.message, settings, null,
        evidenceV2Enabled ? {
          sourceTurnId: attempt.sourceTurnId, evidence: attempt.evidenceSnapshot
        } : null, accountFenceEnabled ? input.uid : undefined,
        ()=>{providerAttempted=true;lifecycle?.markDispatched();},
        null,prepared.bodySha256,receipt=>{
          observedCharge=receipt.actualUsdTicks;observedUsage=receipt.actualUsage;
        },recovery?()=>recovery.authorizeSingleMessage(attempt,null,requireRuntimeEnabled):null);
      // A validated upstream charge is independent of local persistence.
      observedCharge=value.actualUsdTicks ?? null;
      observedUsage=value.usage ?? null;
      if(!requireKnownSettlement)lifecycle?.markCompleted();
      if (recovery) {
        // Atomic server-owned answer + receipt BEFORE HTTP 200.
        await recovery.persistReply(attempt, value, null, null, interactionEnabled ? prepared : null);
      }
      // Budget closeout is best effort after a durably committed response.
      // Failure leaves the full existing reserve, never grants extra credit.
      try {
        await budget.finish({
          uid: input.uid, requestId: input.requestId,
          status: "completed", nowMs: clock(),
          actualUsdTicks: observedCharge,actualUsage:observedUsage
        });
        budgetClosed=true;
      } catch {
        if (!recovery) throw new PolicyError("unavailable");
      }
      if(requireOwnerActive) await requireOwnerActive(input.uid);
      if(recovery)await recovery.authorizeSingleMessage(attempt,value);
      return Object.freeze({
        text: value.text,
        ...(interactionEnabled && value.interaction
          ? { interaction: value.interaction,
            promptVersion: value.interaction.version } : {}),
        model: value.model,
        actualUsdTicks: value.actualUsdTicks,
        estimatedUsd: value.estimatedUsdFromPublishedRates,
        ...(recovery ? {
          persistedByServer: true, sourceTurnId: attempt.sourceTurnId
        } : {})
      });
    } catch (error) {
      // The trusted adapter's synchronous transport boundary distinguishes
      // a local refusal from an attempted provider operation. Legacy callers
      // without that boundary remain conservative; a crash remains unknown.
      // No automatic second invocation.
      if (recovery) {
        try { await recovery.finishFailed(attempt, { beforeProvider: !providerAttempted, error }); }
        catch { /* status endpoint reports stale/unknown without granting retries */ }
      }
      if(!budgetClosed){
        try {
          await budget.finish({
            uid: input.uid, requestId: input.requestId,
            status: "failed", nowMs: clock(),
            ...(!providerAttempted?NO_DISPATCH_SETTLEMENT:{actualUsdTicks:observedCharge,actualUsage:observedUsage})
          });
          budgetClosed=true;
        } catch { /* full reserve is retained; no retry budget is freed */ }
      }
      if (error instanceof PolicyError) throw error;
      fail("unavailable");
    } finally {
      // Scoped pilot: a completed response without a known, recorded charge
      // is not a settled admission. Keep the durable ticket on uncertainty.
      if(requireKnownSettlement&&budgetClosed&&observedCharge!==null)lifecycle?.markCompleted();
    }
  }
  return async function handle(request){
    if(!admitted)return execute(request);
    if(!request?.auth?.uid||request.app?.appId!==appId||request.app?.alreadyConsumed!==false)fail("unauthenticated");
    return admitted(request.auth.uid,lifecycle=>execute(request,lifecycle));
  };
}
module.exports = {
  createHostedHandler, readOwnerSettings, settingsForCommittedTurn, createProviderOwnerCheck, createAdmittedExecution, CONSENT_VERSION
};
