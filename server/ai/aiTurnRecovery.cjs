"use strict";
const {createAccountRevocationFence}=require("../privacy/accountRevocationFence.cjs");

/**
 * P0.1 opt-in STAGING-only server owned AI turn receipts.
 * The existing immutable quota/money ledger remains separate; no prompt,
 * reply, token, raw profile or diary data is ever written to a receipt.
 * Completed structured replies may retain bounded effective policy settings;
 * these are source-linked provenance, scrubbed by the existing deletion worker.
 * Successful replies are stored only in the authenticated owner's existing
 * session, atomically with the metadata receipt BEFORE HTTP success.
 */
const { PolicyError, CAPACITY_CODES, capacityCode } = require("./policy.cjs");
const {createHash}=require("node:crypto");
const {requestLedgerPath,ORDINARY_ACCOUNTING_VERSION}=require("./hostedBudget.cjs");
const { modePolicy, validAutoRouting, ROUTER_VERSION } = require("./interactionModes.cjs");
const { normalizeSettings } = require("./interactionContract.cjs");
const { MODEL } = require("./xaiContract.cjs");
const { isDeepStrictEqual } = require("node:util");
const { normalizeOrdinaryCoverage } = require("./contextLevels.cjs");
const { evidenceSnapshot } = require("./ownerEvidenceV2.cjs");
const { createProvenanceKeyring } = require("./recommendationProvenanceKeyring.cjs");
const PROJECT = "reflect-ai-staging";
const NAMESPACE = "reflect-8fdc8";
const REQUEST = /^[A-Za-z0-9_-]{12,80}$/;
const RESOURCE = /^[A-Za-z0-9_-]{1,128}$/;
const SOURCE = /^user-[A-Za-z0-9_-]{12,80}$/;
const LEASE_MS = 120000; // > Railway request deadline + provider timeout
const MAX_ATTEMPTS = 6;
const SAFE_ERRORS = new Set([
  "invalid-argument", "permission-denied", "unauthenticated",
  "already-exists", "resource-exhausted", "context-capacity-exceeded", "unavailable",
  ...CAPACITY_CODES,
  "invalid-provider-response", "xai-invalid-request",
  "xai-unauthorized", "xai-forbidden", "xai-endpoint-not-found",
  "xai-rate-limited", "xai-upstream-timeout", "xai-upstream-error",
  "xai-request-too-large", "xai-unavailable",
  "xai-response-incomplete", "xai-envelope-invalid",
  "xai-interaction-invalid", "xai-transport-invalid"
]);
const fail = code => { throw new PolicyError(code); };
const plain = value => Boolean(value) && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const valid = (pattern, value) => typeof value === "string" && pattern.test(value);
// The provider adapter strips upstream bodies and exposes only a numeric HTTP
// code as non-enumerable trusted server metadata. Match the Railway gateway's
// redacted categories on receipt; never store response content or headers.
function codeOf(e) {
  const capacity=capacityCode(e);if(capacity)return capacity;
  if (e?.code === "invalid-provider-response") {
    const trustedStages = Object.freeze({
      incomplete: "xai-response-incomplete",
      envelope: "xai-envelope-invalid",
      "interaction-contract": "xai-interaction-invalid",
      "transport-shape": "xai-transport-invalid"
    });
    if (Object.hasOwn(trustedStages, e.providerFailureStage)) {
      return trustedStages[e.providerFailureStage];
    }
  }
  if (e?.code === "unavailable" &&
      Number.isInteger(e.upstreamHttpStatus)) {
    const safe = Object.freeze({
      400: "xai-invalid-request", 401: "xai-unauthorized",
      403: "xai-forbidden", 404: "xai-endpoint-not-found",
      408: "xai-upstream-timeout", 413: "xai-request-too-large",
      422: "xai-invalid-request", 429: "xai-rate-limited"
    });
    return safe[e.upstreamHttpStatus] ||
      (e.upstreamHttpStatus >= 500 ? "xai-upstream-error" : "xai-unavailable");
  }
  return SAFE_ERRORS.has(e?.code) ? e.code : "unavailable";
}
const nowOk = value => Number.isSafeInteger(value) && value > 0;

function validateTurnTarget({ uid, sessionId, sourceTurnId }) {
  if (!valid(RESOURCE, uid) || !valid(RESOURCE, sessionId) ||
      !valid(SOURCE, sourceTurnId)) fail("invalid-argument");
  return Object.freeze({ uid, sessionId, sourceTurnId });
}
function sessionPath(target) {
  return `artifacts/${NAMESPACE}/users/${target.uid}/sessions/${target.sessionId}`;
}
function receiptPath(target) {
  // Existing Firestore Rules deny ALL browser access to _reflectAiPrivate.
  // The authenticated user session remains the only content storage.
  return `_reflectAiPrivate/${NAMESPACE}/attemptOwners/${target.uid}` +
    `/sessions/${target.sessionId}/turns/${target.sourceTurnId}`;
}
function sourceEvidence(data, sourceTurnId, expectedMessage) {
  const history = data?.chatHistory;
  if (!Array.isArray(history) || history.length > 1000) fail("invalid-session-history");
  const index = history.findIndex(t => t?.role === "user" && t?.id === sourceTurnId);
  if (index === -1 ||
      history.filter(t => t?.id === sourceTurnId).length !== 1 ||
      (data.ownerUid && data.ownerUid !== undefined && typeof data.ownerUid !== "string")) {
    fail("permission-denied");
  }
  if ((data.ownerUid != null && data.ownerUid !== data.__expectedUid) ||
      (data.uid != null && data.uid !== data.__expectedUid)) fail("permission-denied");
  if (expectedMessage !== undefined && history[index]?.content !== expectedMessage) {
    fail("permission-denied");
  }
  let hasReply = history.some(t=>t?.role==="assistant"&&t.sourceTurnId===sourceTurnId);
  for (let i = index + 1; i < history.length; i++) {
    if (history[i]?.role === "user") break;
    if (history[i]?.role === "assistant") hasReply = true;
  }
  return { history, index, hasReply };
}
function checkSession(snapshot, target, expectedMessage) {
  if (!snapshot?.exists) fail("not-found");
  const data = snapshot.data();
  if (!plain(data)) fail("permission-denied");
  const scoped = { ...data, __expectedUid: target.uid };
  const result = sourceEvidence(scoped, target.sourceTurnId, expectedMessage);
  return { data, ...result };
}
// A previously prepared structured attempt can be repeated only with
// the same effective policy and exact serialized provider body. Historical
// receipts without either field retain their prior settlement contract;
// partially recorded bindings never qualify for retry.
function completeRetryBinding(receipt){
  const identity=receipt?.executionIdentity,digest=receipt?.executionDispatchDigest;
  return (identity===undefined&&digest===undefined)||
    (plain(identity)&&identity.version==="reflect.execution-identity.v1"&&valid(/^[a-f0-9]{64}$/,digest));
}
function publicState(receipt, hasReply, nowMs, retrySafe=false) {
  if (!receipt) {
    return { status: hasReply ? "reply_exists" : "not_tracked",
      billedPossible: !hasReply, canRetry: false, errorCode: null,
      requestId: null, assistantTurnId: null };
  }
  if (!plain(receipt) || !valid(REQUEST, receipt.requestId)) fail("unavailable");
  const expired = receipt.status === "provider_pending" &&
    (!nowOk(receipt.leaseUntilMs) || receipt.leaseUntilMs <= nowMs);
  const status = expired ? "outcome_unknown" : receipt.status;
  const possible = Boolean(receipt.billedPossible) ||
    ["provider_pending","outcome_unknown","failed_after_provider","persisted_reply"].includes(status);
  // Explicit history approval has no supported retry route yet. A known
  // financial outcome alone cannot authorize reusing an old consent grant.
  const canRetry = !hasReply && retrySafe===true && completeRetryBinding(receipt) && receipt.contextMode!=="consented-session" &&
    ["failed_before_provider","failed_after_provider"].includes(status) &&
    Number.isInteger(receipt.attemptsCount) &&
    receipt.attemptsCount < MAX_ATTEMPTS;
  return {
    status: hasReply && status !== "persisted_reply" ? "reply_exists" : status,
    billedPossible: possible, canRetry: canRetry && !hasReply,
    errorCode: SAFE_ERRORS.has(receipt.errorCode) ? receipt.errorCode : null,
    requestId: receipt.requestId,
    assistantTurnId: status === "persisted_reply" && hasReply
      ? receipt.assistantTurnId : null
  };
}

// Retry requires a new receipt that binds the committed source and original
// context mode. Old receipts do not prove which scope was sent.
const CONTEXT_MODES=Object.freeze(["single-message","current-session","consented-session"]);
function sourceFingerprint(source){
  return createHash("sha256").update(JSON.stringify([source.id,source.content,
    source.contextMode??null,source.interactionMode??null])).digest("hex");
}
function sourceMatches(receipt,source){
  if(!receipt||!CONTEXT_MODES.includes(receipt.contextMode)||
     typeof receipt.sourceFingerprint!=="string"||receipt.sourceFingerprint!==sourceFingerprint(source))return false;
  return receipt.contextMode==="current-session"?source.contextMode==="current-session":
    receipt.contextMode==="single-message"?source.contextMode===undefined:
    source.contextMode===undefined||source.contextMode==="consented-session";
}
// Only a failed, terminal versioned ledger with known actual charge is
// evidence of completed financial settlement. Missing, reserved, historical,
// or unknown-hold entries cannot authorize a new potentially paid call.
function recoverySettlement(receipt,ledger){
  if(!receipt)return "unknown";
  if(receipt.status==="failed_before_provider"&&receipt.billedPossible===false&&
     receipt.noDispatchConfirmed===true){
    if(ledger===null)return "not-dispatched";
    if(ledger?.accountingVersion===ORDINARY_ACCOUNTING_VERSION&&
       ledger.contextMode===receipt.contextMode&&ledger.status==="failed"&&
       ledger.settlementState==="not-dispatched"&&ledger.certifiedNoDispatch===true&&
       ledger.actualUsdTicks===0&&ledger.actualUsage?.inputTokens===0&&ledger.actualUsage?.outputTokens===0)
      return "not-dispatched";
  }
  if(receipt.status==="failed_after_provider"&&ledger?.accountingVersion===ORDINARY_ACCOUNTING_VERSION&&
     ledger.contextMode===receipt.contextMode&&ledger.status==="failed"&&
     ledger.certifiedNoDispatch!==true&&["actual-settled","actual-exceeds-reserve"].includes(ledger.settlementState)&&
     Number.isSafeInteger(ledger.actualUsdTicks)&&ledger.actualUsdTicks>=0)
    return "settled";
  return "unknown";
}
function validateAttemptPayload(body) {
  if (!plain(body) ||
      !["requestId","message","consent","sessionId","sourceTurnId","retryConfirmed"]
        .every(k => k in body || k === "retryConfirmed") ||
      Object.keys(body).some(k => ![
        "requestId","message","consent","sessionId","sourceTurnId","retryConfirmed"
      ].includes(k)) ||
      !valid(RESOURCE, body.sessionId) || !valid(SOURCE, body.sourceTurnId) ||
      (body.retryConfirmed !== undefined && body.retryConfirmed !== true)) {
    fail("invalid-argument");
  }
  return Object.freeze({
    base: { requestId: body.requestId, message: body.message, consent: body.consent },
    sessionId: body.sessionId, sourceTurnId: body.sourceTurnId,
    retryConfirmed: body.retryConfirmed === true
  });
}
function validateStatusBody(body) {
  if (!plain(body) ||
      !["sessionId,sourceTurnId","includeExecutionIdentity,sessionId,sourceTurnId"].includes(Object.keys(body).sort().join(",")) ||
      (Object.hasOwn(body,"includeExecutionIdentity") && body.includeExecutionIdentity !== true) ||
      !valid(RESOURCE, body.sessionId) || !valid(SOURCE, body.sourceTurnId)) {
    fail("invalid-argument");
  }
  return body;
}

// Only the trusted executor may pass the exact prepared request whose body
// digest the concrete adapter verified before transport. No client/model
// identity field is accepted. This records policy actually applied, not a
// claim that the model followed the prompt or a professional qualification.
function executionIdentityForRequest(prepared, attempt) {
  const request = prepared?.request;
  if (!request || !plain(request.settings) || !plain(request.classification) ||
      request.body?.model !== MODEL ||
      !valid(/^[a-f0-9]{64}$/, prepared.bodySha256)) fail("invalid-provider-response");
  const settings = normalizeSettings({schemaVersion:1, autoSaveRecommendations:false, ...request.settings});
  if (!isDeepStrictEqual(settings, request.settings)) fail("invalid-provider-response");
  const format = request.body?.text?.format?.name;
  const promptVersion = format === "reflect_interaction_v1" ? "reflect.interaction.v1" :
    format === "reflect_interaction_v2" ? "reflect.interaction.v2" : null;
  if (!promptVersion) fail("invalid-provider-response");
  const instructor = request.classification.goalInstructor === true;
  // Instructor uses its distinct task prompt, not the ordinary mode/manner.
  // Its only applied conversational preference is address form.
  if (instructor) return Object.freeze({
    version:"reflect.execution-identity.v1", author:"ai", model:MODEL,
    promptVersion, policyVersion:"reflect.goal-instructor.v1", taskRole:"goal-instructor",
    selection:"goal-review", reasonCode:"authorized-goal-review", method:null,
    settingsVersion:1, effectiveSettings:Object.freeze({addressForm:settings.addressForm})
  });
  const auto = attempt.interactionMode === "auto";
  const routing = request.classification.routing;
  if(auto){
    if(!validAutoRouting(routing)||routing.method!==settings.interactionMode)fail("permission-denied");
  }else if(routing!==undefined)fail("permission-denied");
  const manual = !auto && attempt.interactionMode !== undefined;
  if (manual && attempt.interactionMode !== settings.interactionMode) fail("permission-denied");
  return Object.freeze({
    version:"reflect.execution-identity.v1", author:"ai", model:MODEL,
    promptVersion, policyVersion:"reflect.interaction-modes.v1", taskRole:"conversation",
    selection:auto?"auto":manual?"manual":"inherited",
    reasonCode:auto?routing.reasonCode:manual?"committed-turn-mode":"account-or-safe-default",
    ...(auto?{routingVersion:ROUTER_VERSION,candidates:Object.freeze([...routing.candidates])}:{}),
    method:settings.interactionMode, settingsVersion:1, effectiveSettings:Object.freeze({...settings})
  });
}
function executionIdentityForReply(prepared,attempt,reply){
  const identity=executionIdentityForRequest(prepared,attempt);
  if(reply.model!==MODEL||reply.interaction?.version!==identity.promptVersion||
     (identity.taskRole==="goal-instructor"?reply.goalInstructorVersion!=="reflect.goal-instructor.v1":
       reply.goalInstructorVersion!==undefined))fail("invalid-provider-response");
  return identity;
}

// Owner-writable chatHistory alone is never proof of actual execution.
// Reuse the existing private receipt and exact signed answer. No HMAC,
// prompt, transcript or additional persisted digest is exposed.
function verifiedExecutionProjection({receipt,history,index,target,projectId,signing}) {
  const identity=receipt?.executionIdentity;
  const source=history[index];
  if (!signing || !plain(identity) || receipt.status!=="persisted_reply" ||
      receipt.uid!==target.uid || receipt.sessionId!==target.sessionId ||
      receipt.sourceTurnId!==target.sourceTurnId || !valid(REQUEST,receipt.requestId) ||
      receipt.assistantTurnId!=="assistant-"+receipt.requestId ||
      !sourceMatches(receipt,source)) return null;
  const matches=history.filter(turn=>turn?.id===receipt.assistantTurnId);
  if(matches.length!==1)return null;
  const answer=matches[0];
  if(history.indexOf(answer)<=index || answer.role!=="assistant" ||
     answer.sourceTurnId!==target.sourceTurnId ||
     !signing.verify({projectId,...target,assistantTurnId:answer.id,
       sourceText:source.content,assistantText:answer.content,interaction:answer.interaction},
       receipt.provenance))return null;
  const {effectiveSettings:settings,promptVersion,method,selection}=identity;
  if(!plain(settings)||!["reflect.interaction.v1","reflect.interaction.v2"].includes(promptVersion)||
     answer.interaction?.version!==promptVersion)return null;
  const common={version:"reflect.execution-identity.v1",author:"ai",model:MODEL,promptVersion,settingsVersion:1};
  let expected;
  if(identity.taskRole==="goal-instructor"){
    if(answer.goalInstructorVersion!=="reflect.goal-instructor.v1" ||
       source.goalReview?.version!=="reflect.goal-review.v1" ||
       !["vy","ty"].includes(settings.addressForm))return null;
    expected={...common,policyVersion:"reflect.goal-instructor.v1",taskRole:"goal-instructor",
      selection:"goal-review",reasonCode:"authorized-goal-review",method:null,
      effectiveSettings:{addressForm:settings.addressForm}};
  }else{
    if(answer.goalInstructorVersion!==undefined || !modePolicy(method) ||
       !["manual","inherited","auto"].includes(selection) ||
       (selection==="manual" ? source.interactionMode!==method || answer.interactionMode!==method :
        selection==="auto" ? source.interactionMode!=="auto" || answer.interactionMode!==method :
         source.interactionMode!==undefined || answer.interactionMode!==undefined))return null;
    if(selection==="auto"&&!validAutoRouting({version:identity.routingVersion,method,
      reasonCode:identity.reasonCode,candidates:identity.candidates}))return null;
    const normalized=normalizeSettings({schemaVersion:1,autoSaveRecommendations:false,...settings});
    if(normalized.interactionMode!==method)return null;
    expected={...common,policyVersion:"reflect.interaction-modes.v1",taskRole:"conversation",
      selection,reasonCode:selection==="auto"?identity.reasonCode:selection==="manual"?"committed-turn-mode":"account-or-safe-default",
      ...(selection==="auto"?{routingVersion:ROUTER_VERSION,candidates:[...identity.candidates]}:{}),
      method,effectiveSettings:normalized};
  }
  if(!isDeepStrictEqual(identity,expected))return null;
  return {executionIdentity:expected,
    assistantContentSha256:createHash("sha256").update(answer.content,"utf8").digest("hex")};
}

function createAiTurnRecovery({ db, projectId, clock = Date.now, provenance = null, accountFenceEnabled = false }) {
  if (projectId !== PROJECT || !db || typeof db.doc !== "function" ||
      typeof db.runTransaction !== "function" || typeof clock !== "function") {
    fail("unsafe-environment");
  }
  // Explicit server-only dependency injection; no environment activation yet.
  let signing = null;
  if (provenance !== null) {
    try {
      if (!plain(provenance)) throw Error("invalid-keyring");
      const fields = Object.keys(provenance).sort().join(",");
      if (fields === "key,keyId") {
        // Compatibility for existing opt-in fixtures and server callers.
        signing = createProvenanceKeyring({
          activeKeyId: provenance.keyId, keys: [provenance]
        });
      } else if (fields === "activeKeyId,keys") {
        signing = createProvenanceKeyring(provenance);
      } else {
        throw Error("invalid-keyring");
      }
    } catch {
      fail("unsafe-environment");
    }
  }
  const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:accountFenceEnabled});
  const claimedMessages = new WeakMap();
  // Bind explicit ordinary one-message claims to the exact saved source,
  // independently of the mutable receipt and optional provenance signing.
  const singleSources = new WeakMap();
  // Only a private source-linked SHA-256 is retained for retry equality;
  // never store the body itself or expose the digest in status/answer.
  const preparedDispatches = new WeakMap();
  const retryBindings = new WeakMap();
  const refs = target => ({ session: db.doc(sessionPath(target)),
    receipt: db.doc(receiptPath(target)),
    guard: db.doc(`_reflectAiPrivate/${NAMESPACE}/attemptOwners/${target.uid}/sessions/${target.sessionId}`) });
  // Deletion is independent of optional provenance signing. Both legacy
  // and signed claims, provider-start receipts, reply writes and status
  // must honor the same private tombstone inside their transaction.
  async function requireUnrevoked(tx, guard) {
    const snap = await tx.get(guard);
    if (snap.exists && snap.data()?.provenanceRevoked !== false) {
      fail("permission-denied");
    }
  }

  async function readSettlement(tx,uid,previous){
    if(!previous||!valid(REQUEST,previous.requestId)||!["failed_before_provider","failed_after_provider"].includes(previous.status))return "unknown";
    const ledger=await tx.get(db.doc(requestLedgerPath(uid,previous.requestId)));
    return recoverySettlement(previous,ledger.exists?ledger.data():null);
  }

  async function claim({ uid, sessionId, sourceTurnId, requestId, message, retryConfirmed,
    collectEvidence = false, expectedContextMode }) {
    const target = validateTurnTarget({ uid, sessionId, sourceTurnId });
    if (!valid(REQUEST, requestId) || typeof message !== "string" ||
        !message.trim() || typeof retryConfirmed !== "boolean" ||
        typeof collectEvidence !== "boolean" || (expectedContextMode!==undefined&&
        !["single-message","current-session","consented-session"].includes(expectedContextMode))) fail("invalid-argument");
    const first = sourceTurnId === "user-" + requestId;
    if (!first && !retryConfirmed) fail("permission-denied");
    if(first&&retryConfirmed)fail("permission-denied");
    const nowMs = clock();
    if (!nowOk(nowMs)) fail("unavailable");
    const { session, receipt, guard } = refs(target);
    return db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,target.uid);
      await requireUnrevoked(tx, guard);
      const [stored, prior] = await Promise.all([tx.get(session), tx.get(receipt)]);
      const { hasReply, history, index, data } = checkSession(stored, target, message);
      // Server reads the exact committed user turn in an owner-scoped
      // Firestore transaction. Client cannot add a mode to the HTTP payload.
      const source=history[index];
      // A saved contextual turn must never be silently retried through the
      // one-message route. Old unmarked turns remain compatible.
      const contextMode=source?.contextMode;
      const routeMode=expectedContextMode??contextMode??"single-message";
      if(!CONTEXT_MODES.includes(routeMode)||data.archivedAt!=null||
         (!first&&routeMode==="consented-session"))fail("permission-denied");
      if(expectedContextMode!==undefined&&(
         (expectedContextMode==="current-session"&&contextMode!=="current-session")||
         (expectedContextMode==="single-message"&&contextMode!==undefined)||
         (expectedContextMode==="consented-session"&&contextMode!==undefined&&contextMode!=="consented-session")))
        fail("permission-denied");
      const turnMode = source?.interactionMode;
      if (turnMode !== undefined && turnMode !== "auto" && !modePolicy(turnMode)) {
        fail("invalid-session-history");
      }
      if (hasReply) fail("already-exists");
      const previous = prior.exists ? prior.data() : null;
      const priorIds=previous?.attemptRequestIds??(previous?[previous.requestId]:[]);
      if(!Array.isArray(priorIds)||priorIds.length>MAX_ATTEMPTS||
         priorIds.some(id=>!valid(REQUEST,id))||new Set(priorIds).size!==priorIds.length||
         (previous&&!priorIds.includes(previous.requestId)))fail("permission-denied");
      if (!previous && !first) fail("permission-denied");
      if (previous) {
        if(!sourceMatches(previous,source)||previous.contextMode!==routeMode||
           index!==history.length-1)fail("permission-denied");
        const settlement=await readSettlement(tx,uid,previous);
        const state = publicState(previous, false, nowMs,settlement!=="unknown");
        if (!retryConfirmed || !state.canRetry ||
            priorIds.includes(requestId) ||
            !Number.isInteger(previous.attemptsCount) ||
            previous.attemptsCount >= MAX_ATTEMPTS) fail("already-exists");
      }
      tx.set(receipt, {
        schemaVersion: 1, uid, sessionId, sourceTurnId, requestId,
        contextMode:routeMode,sourceFingerprint:sourceFingerprint(source),
        status: "provider_pending", billedPossible: false, errorCode: null,
        attemptsCount: previous ? previous.attemptsCount + 1 : 1,
        attemptRequestIds:[...priorIds,requestId],
        leaseUntilMs: nowMs + LEASE_MS, updatedAt: new Date(nowMs),
        createdAt: previous?.createdAt ?? new Date(nowMs), assistantTurnId: null,
        ...(previous?.executionIdentity!==undefined?{executionIdentity:previous.executionIdentity,
          executionDispatchDigest:previous.executionDispatchDigest}:{})
      });
      const attempt = Object.freeze({
        ...target, requestId,contextMode:routeMode,
        ...(turnMode === undefined ? {} : { interactionMode: turnMode }),
        ...(collectEvidence ? { evidenceSnapshot: evidenceSnapshot(data) } : {})
      });
      if (signing) claimedMessages.set(attempt, message);
      if(expectedContextMode==="single-message")singleSources.set(attempt,sourceFingerprint(source));
      if(previous?.executionIdentity!==undefined)retryBindings.set(attempt,{
        identity:previous.executionIdentity,digest:previous.executionDispatchDigest});
      return attempt;
    });
  }

  function assertPreparedRetry(attempt,prepared=null){
    const prior=retryBindings.get(attempt);
    if(!prior)return;
    if(!prepared||prepared.bodySha256!==prior.digest||
       !isDeepStrictEqual(executionIdentityForRequest(prepared,attempt),prior.identity))
      fail("permission-denied");
  }

  async function providerStarted(attempt,prepared=null) {
    assertPreparedRetry(attempt,prepared);
    const target = validateTurnTarget(attempt);
    const identity=prepared===null?null:executionIdentityForRequest(prepared,attempt);
    if(attempt.interactionMode==="auto"&&!identity)fail("permission-denied");
    const nowMs = clock();
    const { receipt, guard, session } = refs(target);
    await db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,target.uid);
      await requireUnrevoked(tx, guard);
      const snap = await tx.get(receipt);
      const data = snap.exists && snap.data();
      if (!data || data.requestId !== attempt.requestId ||
          data.status !== "provider_pending") fail("already-exists");
      if(data.billedPossible!==false)fail("already-exists");
      const prior=retryBindings.get(attempt);
      if(identity){
        const stored=await tx.get(session);
        const {history,index,hasReply}=checkSession(stored,target);
        if(hasReply||!sourceMatches(data,history[index])||
           (prior?data.executionDispatchDigest!==prior.digest||!isDeepStrictEqual(data.executionIdentity,prior.identity):
             data.executionIdentity!==undefined||data.executionDispatchDigest!==undefined))fail("permission-denied");
      }else if(data.executionIdentity!==undefined||data.executionDispatchDigest!==undefined)fail("permission-denied");
      tx.update(receipt, { billedPossible: true, updatedAt: new Date(nowMs),
        ...(identity?{executionIdentity:identity,executionDispatchDigest:prepared.bodySha256}:{}) });
    });
    if(identity)preparedDispatches.set(attempt,{bodySha256:prepared.bodySha256,identity});
  }

  function requireSingleSource(attempt, stored, snap, status) {
    const fingerprint=singleSources.get(attempt);
    const data=snap.exists?snap.data():null;
    if(!fingerprint||!stored.exists||!plain(data)||data.schemaVersion!==1||
       data.uid!==attempt.uid||data.sessionId!==attempt.sessionId||
       data.sourceTurnId!==attempt.sourceTurnId||data.requestId!==attempt.requestId||
       data.contextMode!=="single-message"||data.sourceFingerprint!==fingerprint||
       data.status!==status||data.billedPossible!==true)fail("permission-denied");
    const checked=checkSession(stored,attempt);
    if(checked.data.archivedAt!=null||!sourceMatches(data,checked.history[checked.index]))
      fail("permission-denied");
    const dispatch=preparedDispatches.get(attempt);
    if(dispatch?(data.executionDispatchDigest!==dispatch.bodySha256||
       !isDeepStrictEqual(data.executionIdentity,dispatch.identity)):
       (data.executionIdentity!==undefined||data.executionDispatchDigest!==undefined))
      fail("permission-denied");
    if(status==="provider_pending"){
      const now=clock();
      if(checked.hasReply||data.assistantTurnId!==null||!nowOk(now)||
         !nowOk(data.leaseUntilMs)||data.leaseUntilMs<=now)fail("permission-denied");
    }
    return {...checked,receipt:data};
  }

  // Read-only reauthorization at the adapter's pre-egress, in-flight and
  // response boundaries. No lock or claim of remote cancellation.
  async function authorizeSingleMessage(attempt, reply=null, requireRuntimeEnabled=false) {
    if(typeof requireRuntimeEnabled!=="boolean"||(requireRuntimeEnabled&&(!accountFence||reply!==null)))fail("unsafe-environment");
    const target=validateTurnTarget(attempt),{session,receipt,guard}=refs(target);
    return db.runTransaction(async tx=>{
      if(accountFence){
        try{await accountFence.requireActive(tx,target.uid);}
        catch(error){if(error?.message==="account-revoked")fail("permission-denied");throw error;}
      }
      // The pinned hosted runtime reads the kill switch and exact claimed
      // source in the SAME read-only transaction. No async flag read may
      // follow this authorization before invoking the external transport.
      if(requireRuntimeEnabled){
        const flag=await tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai"));
        if(flag?.exists!==true||flag.data()?.enabled!==true)fail("unavailable");
      }
      await requireUnrevoked(tx,guard);
      const [stored,snap]=await Promise.all([tx.get(session),tx.get(receipt)]);
      const current=requireSingleSource(attempt,stored,snap,reply===null?"provider_pending":"persisted_reply");
      if(reply!==null){
        const id="assistant-"+attempt.requestId;
        const matches=current.history.filter(turn=>turn?.id===id);
        const saved=matches[0];
        if(current.receipt.assistantTurnId!==id||matches.length!==1||
           saved.role!=="assistant"||saved.sourceTurnId!==target.sourceTurnId||
           saved.content!==reply.text.trim()||
           !isDeepStrictEqual(saved.interaction,reply.interaction))fail("permission-denied");
      }
      return true;
    });
  }

  async function finishFailed(attempt, { beforeProvider, error } = {}) {
    const target = validateTurnTarget(attempt);
    const nowMs = clock();
    const { receipt } = refs(target);
    await db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,target.uid);
      const snap = await tx.get(receipt);
      const data = snap.exists && snap.data();
      if (!data || data.requestId !== attempt.requestId ||
          data.status !== "provider_pending") return;
      tx.update(receipt, {
        status: beforeProvider ? "failed_before_provider" : "failed_after_provider",
        billedPossible: !beforeProvider, noDispatchConfirmed:beforeProvider===true,errorCode: codeOf(error),
        updatedAt: new Date(nowMs)
      });
    });
  }

  async function persistReply(attempt, reply, authorizeCommit = null, contextCoverage = null, prepared = null) {
    if(authorizeCommit!==null&&typeof authorizeCommit!=="function")fail("unsafe-environment");
    // Descriptive counts supplied separately by the guarded ordinary executor,
    // never by the model or the public request. Store no excerpts or digest.
    const coverage=contextCoverage===null?null:normalizeOrdinaryCoverage(contextCoverage,
      contextCoverage?.availableTurns-contextCoverage?.omittedTurns);
    if(contextCoverage!==null&&(!coverage||authorizeCommit===null))fail("invalid-argument");
    const target = validateTurnTarget(attempt);
    if (!reply || typeof reply.text !== "string" || !reply.text.trim() ||
        reply.text.length > 2400) fail("invalid-provider-response");
    const executionIdentity = prepared === null ? null : executionIdentityForReply(prepared, attempt, reply);
    const dispatch=preparedDispatches.get(attempt);
    if((attempt.interactionMode==="auto"&&!dispatch)||(dispatch&&(!prepared||
       dispatch.bodySha256!==prepared.bodySha256||!isDeepStrictEqual(dispatch.identity,executionIdentity))))fail("permission-denied");
    const nowMs = clock(), { session, receipt, guard } = refs(target);
    const answerId = "assistant-" + attempt.requestId;
    const sourceText = signing ? claimedMessages.get(attempt) : undefined;
    if (signing && typeof sourceText !== "string") fail("permission-denied");
    await db.runTransaction(async tx => {
      if(accountFence) await accountFence.requireActive(tx,target.uid);
      await requireUnrevoked(tx, guard);
      const [stored, snap] = await Promise.all([tx.get(session), tx.get(receipt)]);
      const { history, hasReply, index } = checkSession(stored, target, sourceText);
      if(coverage&&(history[index]?.contextMode!=="current-session"||coverage.availableTurns!==index))fail("permission-denied");
      const data = snap.exists && snap.data();
      if (!data || data.requestId !== attempt.requestId ||
          data.status !== "provider_pending") fail("already-exists");
      if(!sourceMatches(data,history[index]))fail("permission-denied");
      if(singleSources.has(attempt))requireSingleSource(attempt,stored,snap,"provider_pending");
      if(dispatch&&(data.executionDispatchDigest!==dispatch.bodySha256||
         !isDeepStrictEqual(data.executionIdentity,executionIdentity)))fail("permission-denied");
      if(retryBindings.has(attempt)&&!dispatch)fail("permission-denied");
      if (hasReply || history.some(x => x?.id === answerId)) fail("already-exists");
      // Trusted memory route adds the grant and exact approved source to
      // this transaction's read set. A concurrent revoke conflicts with
      // commit or serializes after it; no separate preflight assertion.
      if(authorizeCommit!==null&&await authorizeCommit(tx,stored)!==true)fail("permission-denied");
      const instructor=reply.goalInstructorVersion;
      if(instructor!==undefined&&(instructor!=="reflect.goal-instructor.v1"||!coverage||authorizeCommit===null||history[index]?.goalReview?.version!=="reflect.goal-review.v1"))fail("permission-denied");
      const assistantTurn = {
        id: answerId, role: "assistant", sourceTurnId: target.sourceTurnId,
        ...(instructor?{goalInstructorVersion:instructor}:{}),
        content: reply.text.trim(), timestamp: new Date(nowMs),
        ...(coverage?{contextCoverage:coverage}:{}),
        ...(attempt.interactionMode==="auto"
          ? (executionIdentity?.method?{interactionMode:executionIdentity.method}:{})
          : attempt.interactionMode ? { interactionMode: attempt.interactionMode } : {}),
        ...(reply.interaction?.version === "reflect.interaction.v1" ||
             reply.interaction?.version === "reflect.interaction.v2"
          ? { interaction: reply.interaction } : {})
      };
      const provenanceReceipt = signing && assistantTurn.interaction
        ? signing.sign({ projectId, uid: target.uid, sessionId: target.sessionId,
          sourceTurnId: target.sourceTurnId, assistantTurnId: answerId,
          sourceText, assistantText: assistantTurn.content,
          interaction: assistantTurn.interaction })
        : null;
      // Both writes commit together. Concurrent arrayUnion writes to session
      // cause a transaction retry rather than erasing a second browser's turn.
      tx.update(session, { chatHistory: [...history, assistantTurn],
        updatedAt: new Date(nowMs) });
      tx.update(receipt, {
        status: "persisted_reply", billedPossible: true,
        assistantTurnId: answerId, errorCode: null, updatedAt: new Date(nowMs),
        ...(coverage?{contextCoverage:coverage}:{}),
        // Private receipt links the actual policy to this exact assistant ID.
        // Do not trust a client-writable chatHistory identity projection.
        ...(executionIdentity ? { executionIdentity } : {}),
        ...(provenanceReceipt ? { provenance: provenanceReceipt } : {})
      });
    });
    return answerId;
  }

  async function status({ uid, sessionId, sourceTurnId, includeExecutionIdentity=false }) {
    if(typeof includeExecutionIdentity!=="boolean")fail("invalid-argument");
    const target = validateTurnTarget({ uid, sessionId, sourceTurnId });
    const { session, receipt, guard } = refs(target);
    return db.runTransaction(async tx=>{
      if(accountFence) await accountFence.requireActive(tx,target.uid);
      await requireUnrevoked(tx,guard);
      const [stored,snap]=await Promise.all([tx.get(session),tx.get(receipt)]);
      const {hasReply,history,index,data:sessionData}=checkSession(stored,target);
      const data=snap.exists?snap.data():null;
      const settlement=await readSettlement(tx,uid,data);
      const safe=settlement!=="unknown"&&sourceMatches(data,history[index])&&
        index===history.length-1&&sessionData.archivedAt==null;
      const state=publicState(data,hasReply,clock(),safe);
      const projection=includeExecutionIdentity && accountFence && state.status==="persisted_reply"
        ? verifiedExecutionProjection({receipt:data,history,index,target,projectId,signing}):null;
      return Object.freeze({...state,settlement,sessionId,sourceTurnId,...(projection||{})});
    });
  }

  return Object.freeze({ claim, assertPreparedRetry, providerStarted, authorizeSingleMessage, finishFailed, persistReply, status });
}
module.exports = {
  createAiTurnRecovery, validateAttemptPayload, validateStatusBody,
  validateTurnTarget, publicState, LEASE_MS
};
