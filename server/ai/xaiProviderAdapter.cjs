"use strict";

/**
 * Stage04F: server-only xAI Responses transport, NOT a callable or deployment.
 *
 * The authenticated Firebase callable MUST complete SDK Auth + signed App Check,
 * exact one-message consent, owner-scoped idempotency, atomic quota + global
 * budget reservation, and server kill-switch BEFORE calling invoke().
 * This adapter deliberately does not pretend to enforce those external gates.
 *
 * No default network transport or API credential is installed. The future
 * staging runtime must inject an explicit fetch-compatible transport and
 * a Firebase Secret Manager-bound credential reader. No automatic retries.
 * NEVER import this module from src/ or expose it as a public route.
 *
 * M3 optional third argument is SERVER-ONLY and DEFAULT OFF. It must come
 * exclusively from a fresh consented sessionMemory.authorize() result after
 * preview digest approval and durable user-turn persistence. The adapter is
 * not an Auth, App Check, consent, receipt, idempotency or budget gate.
 * Hosted/Railway live handlers currently call invoke() with two arguments.
 */
const { createHash } = require("node:crypto");
const { PolicyError, LIMITS, assertAssembledFootprint, assertOrdinaryFootprint } = require("./policy.cjs");
const { ORDINARY_SELECTION_POLICY } = require("./contextLevels.cjs");
const { readProviderCharge, readTerminalReceipt } = require("./xaiCost.cjs");
const { buildRequest, parseInteraction } = require("./interactionContract.cjs");
const evidenceV2 = require("./interactionEvidenceV2.cjs");
const { isEvidenceSnapshot } = require("./ownerEvidenceV2.cjs");
const {
  MODEL, ENDPOINT, createSyntheticXaiRequest, extractXaiText,
  estimatePublishedUsd
} = require("./xaiContract.cjs");

const MAX_RESPONSE_BYTES = 96 * 1024;
const DEFAULT_TIMEOUT_MS = 20000;
const MAX_TIMEOUT_MS = 30000;
const JSON_CONTENT_TYPE = /^application\/json(?:\s*;|$)/i;
// Only adapters created here can use precise dispatch tracking. Injected
// test/alternative executors must retain conservative admission semantics.
const transportBoundaryAdapters=new WeakSet();
function hasTransportBoundary(adapter){return transportBoundaryAdapters.has(adapter);}

function fail(code, upstreamHttpStatus) {
  const error = new PolicyError(code);
  // Internal, non-enumerable diagnostic metadata. A callable MUST NOT
  // serialize this error into a user-visible response or a content log.
  if (Number.isInteger(upstreamHttpStatus) &&
      upstreamHttpStatus >= 100 && upstreamHttpStatus <= 599) {
    Object.defineProperty(error, "upstreamHttpStatus", {
      value: upstreamHttpStatus, enumerable: false
    });
  }
  throw error;
}

/**
 * Preserve the public PolicyError code and redacted HTTP payload. Only an
 * in-memory, non-enumerable, fixed classification reaches the private attempt
 * receipt. Never include model content, JSON paths, headers or prompts here.
 */
function classifyInvalidProvider(error, stage) {
  if (error instanceof PolicyError && error.code === "invalid-provider-response" &&
      ["transport-shape", "incomplete", "envelope", "interaction-contract"]
        .includes(stage)) {
    Object.defineProperty(error, "providerFailureStage", {
      value: stage, enumerable: false, configurable: true
    });
  }
  throw error;
}

// Bound the caller's wait even when an injected dependency ignores abort.
// Observe late rejection and discard late values; never infer remote settlement.
function abortable(work,signal,onLate=()=>{}){
 return new Promise((resolve,reject)=>{
  let settled=false;
  const abort=()=>{if(!settled){settled=true;signal.removeEventListener("abort",abort);reject(new PolicyError("unavailable"));}};
  if(signal.aborted){abort();return;}
  signal.addEventListener("abort",abort,{once:true});
  Promise.resolve().then(()=>{
   if(signal.aborted)throw new PolicyError("unavailable");
   return work();
  }).then(value=>{
   if(settled){try{Promise.resolve(onLate(value)).catch(()=>{});}catch{}return;}
   settled=true;signal.removeEventListener("abort",abort);resolve(value);
  },error=>{
   if(settled)return;
   settled=true;signal.removeEventListener("abort",abort);reject(error);
  });
 });
}
function discardBody(response){
 try{Promise.resolve(response?.body?.cancel?.()).catch(()=>{});}catch{}
}
async function readLimitedJson(response,signal) {
  const contentType = response.headers?.get?.("content-type");
  if (typeof contentType !== "string" ||
      !JSON_CONTENT_TYPE.test(contentType)) {
    fail("invalid-provider-response");
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null) {
    if (!/^\d+$/.test(lengthHeader) ||
        Number(lengthHeader) > MAX_RESPONSE_BYTES) {
      fail("invalid-provider-response");
    }
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    fail("invalid-provider-response");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  let finished = false;
  try {
    for (;;) {
      const chunk = await abortable(()=>reader.read(),signal);
      if (chunk.done) {
        finished = true;
        break;
      }
      if (!(chunk.value instanceof Uint8Array)) {
        fail("invalid-provider-response");
      }
      received += chunk.value.byteLength;
      if (received > MAX_RESPONSE_BYTES) {
        fail("invalid-provider-response");
      }
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    if (!finished) {
      try { Promise.resolve(reader.cancel()).catch(()=>{}); } catch { /* never expose transport errors */ }
    }
    try { reader.releaseLock(); } catch { /* already closed */ }
  }
  if (received === 0) fail("invalid-provider-response");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail("invalid-provider-response");
  }
}

function serializeXaiRequest(request) {
  const body = JSON.stringify({...request.body, reasoning:{effort:"none"}});
  const serializedBytes = Buffer.byteLength(body,"utf8");
  // Heuristic over the entire wire payload, not a provider tokenizer or charge.
  const estimatedInputTokens = Math.ceil(serializedBytes / 2);
  const maxOutputTokens = request.body.max_output_tokens;
  return Object.freeze({body, bodySha256:createHash("sha256").update(body,"utf8").digest("hex"),
    footprint:Object.freeze({estimator:"wire-utf8-div2-v1", serializedBytes,
      estimatedInputTokens, maxOutputTokens, estimatedTotalTokens:estimatedInputTokens+maxOutputTokens})});
}

// Pure server-owned construction shared by ordinary admission and transport.
// No secret read, provider call, storage write or authorization is performed here.
function prepareXaiRequest(message, interactionConfig = null, consentedContext = null,
  evidenceV2Enabled = false) {
  if(consentedContext!==null&&!interactionConfig)fail("permission-denied");
  const checked=createSyntheticXaiRequest(message);
  const request=interactionConfig
    ? (evidenceV2Enabled
      ? evidenceV2.buildRequest(checked.body.input[1].content,interactionConfig,consentedContext)
      : buildRequest(checked.body.input[1].content,interactionConfig,consentedContext))
    : checked;
  return Object.freeze({checked,request,...serializeXaiRequest(request)});
}

function createXaiProviderAdapter({
  transport, readSecret, timeoutMs = DEFAULT_TIMEOUT_MS,
  evidenceV2Enabled = false, requireOwnerActive = null, ownerPollMs = 1000,
  syntheticScope = null, clock = Date.now
} = {}) {
  // Fail closed. No global fetch, no env fallback, no test fixture in prod.
  if (typeof transport !== "function" ||
      typeof readSecret !== "function" ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS ||
      typeof evidenceV2Enabled !== "boolean" ||
      (requireOwnerActive !== null && typeof requireOwnerActive !== "function") ||
      !Number.isSafeInteger(ownerPollMs) || ownerPollMs < 10 || ownerPollMs > 5000) {
    fail("unsafe-environment");
  }

  // Optional server-owned exact-byte QA scope; not a client authorization,
  // an identity migration, a provider spending cap, or a settlement receipt.
  // Only previously reviewed synthetic requests may cross this boundary.
  let scope=null;
  if(syntheticScope!==null){
    if(!syntheticScope||Object.getPrototypeOf(syntheticScope)!==Object.prototype||
       Object.keys(syntheticScope).sort().join(",")!=="bodySha256,expiresAtMs,uid"||
       typeof syntheticScope.uid!=="string"||!/^[A-Za-z0-9_-]{6,128}$/.test(syntheticScope.uid)||
       !Number.isSafeInteger(syntheticScope.expiresAtMs)||syntheticScope.expiresAtMs<1||
       !Array.isArray(syntheticScope.bodySha256)||syntheticScope.bodySha256.length<1||
       syntheticScope.bodySha256.length>5||
       Array.from(syntheticScope.bodySha256).some(h=>typeof h!=="string"||!/^[a-f0-9]{64}$/.test(h))||
       new Set(syntheticScope.bodySha256).size!==syntheticScope.bodySha256.length||
       requireOwnerActive===null||typeof clock!=="function")fail("unsafe-environment");
    scope={uid:syntheticScope.uid,expiresAtMs:syntheticScope.expiresAtMs,
      digests:new Set(syntheticScope.bodySha256)};
  }
  function requireSyntheticScope(uid,body){
    if(!scope)return;
    const now=clock();
    if(uid!==scope.uid||!Number.isSafeInteger(now)||now<0||
       scope.expiresAtMs<=now||scope.expiresAtMs-now>3600000||
       !scope.digests.has(createHash("sha256").update(body,"utf8").digest("hex")))
      fail("permission-denied");
  }

  async function invoke(message, interactionConfig = null, consentedContext = null,
    turnEvidence = null, ownerUid = undefined, onTransportStart = null,
    reauthorizeContext = null, expectedBodySha256 = null, onObservedReceipt = null,
    reauthorizeSingleSource = null) {
    if(onObservedReceipt!==null&&typeof onObservedReceipt!=="function")fail("unsafe-environment");
    // Only a trusted server caller may supply this final authorization.
    // It does not constitute a lock across the external provider boundary.
    if(reauthorizeContext!==null&&(typeof reauthorizeContext!=="function"||consentedContext===null))
      fail("unsafe-environment");
    if(reauthorizeSingleSource!==null&&(typeof reauthorizeSingleSource!=="function"||
       consentedContext!==null||reauthorizeContext!==null||expectedBodySha256===null))
      fail("unsafe-environment");
    const reauthorize=reauthorizeContext??reauthorizeSingleSource;
    if(onTransportStart!==null&&typeof onTransportStart!=="function")
      fail("unsafe-environment");
    if(requireOwnerActive !== null && (typeof ownerUid!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(ownerUid))) fail("permission-denied");
    if(requireOwnerActive === null && ownerUid !== undefined) fail("unsafe-environment");
    const checkOwner=async()=>{
      try{if(await requireOwnerActive(ownerUid)!==true)fail("permission-denied");}
      catch(error){if(error instanceof PolicyError && error.code==="permission-denied")throw error;fail("unavailable");}
    };
    // M3: only a server-authorized excerpt bundle may become provider input.
    // The legacy one-message path MUST NOT silently drop a supplied context:
    // that would conceal a consent/transport mismatch from the owner.
    if (consentedContext !== null && !interactionConfig) {
      fail("permission-denied");
    }
    // V2 needs a receipt-bound, verified owner source from the trusted
    // server. A browser may not supply source metadata, and the adapter
    // cannot infer owner authorization from a bare message.
    if (evidenceV2Enabled && (!interactionConfig || !turnEvidence ||
        typeof turnEvidence.sourceTurnId !== "string" ||
        !/^[-A-Za-z0-9_]{1,128}$/.test(turnEvidence.sourceTurnId) ||
        !isEvidenceSnapshot(turnEvidence.evidence))) {
      fail("unsafe-environment");
    }
    if (!evidenceV2Enabled && turnEvidence !== null) fail("unsafe-environment");
    // Preserve legacy wire bytes and check the bound ordinary admission snapshot
    // before secret resolution or external I/O.
    const {checked,request,body,bodySha256,footprint}=prepareXaiRequest(
      message,interactionConfig,consentedContext,evidenceV2Enabled);
    if(expectedBodySha256!==null&&
      (typeof expectedBodySha256!=="string"||expectedBodySha256!==bodySha256))
      fail("permission-denied");
    // Recheck before credentials/transport; legacy request bytes unchanged.
    if(consentedContext?.authorizedContext?.selectionPolicy===ORDINARY_SELECTION_POLICY)
      assertOrdinaryFootprint(footprint);
    else if(expectedBodySha256!==null)
      assertAssembledFootprint(footprint,interactionConfig?1024:LIMITS.maxOutputTokens);
    requireSyntheticScope(ownerUid,body);
    const controller=new AbortController();
    const deadline=setTimeout(()=>controller.abort(),timeoutMs);
    const signal=controller.signal;
    let stopped=false,timer=null,denial=null;
    try {
    if(requireOwnerActive) await abortable(checkOwner,signal);
    let secret;
    try {
      secret = await abortable(readSecret,signal);
    } catch {
      fail("unavailable");
    }
    if (typeof secret !== "string" ||
        !/^xai-[A-Za-z0-9_-]{20,250}$/.test(secret)) {
      secret = undefined;
      fail("unavailable");
    }

    // Recheck after asynchronous secret resolution, outside transport error mapping.
    if(requireOwnerActive){try{await abortable(checkOwner,signal);}catch(error){secret=undefined;throw error;}}
    // Secret resolution and account checks may have suspended execution
    // after the original digest/grant validation. Re-read the exact grant,
    // source and approved digest before starting the external transport.
    if(reauthorize!==null){
      try{
        if(await abortable(reauthorize,signal)!==true)fail("permission-denied");
      }catch(error){
        secret=undefined;
        if(error instanceof PolicyError && error.code==="permission-denied")throw error;
        fail("unavailable");
      }
    }
    // Reuse the same owner and exact-context authorization at response
    // boundaries and during transport. A remote request may already have
    // received bytes: cancellation is NOT a remote erasure/drain receipt.
    const fenced=Boolean(requireOwnerActive||reauthorize);
    const checkBoundary=async()=>{
      if(requireOwnerActive)await checkOwner();
      if(reauthorize!==null){
        try{if(await reauthorize()!==true)fail("permission-denied");}
        catch(error){
          if(error instanceof PolicyError && error.code==="permission-denied")throw error;
          fail("unavailable");
        }
      }
    };
    // Serialize boundary reads, so a final check never reuses an older
    // in-flight polling result. The existing deadline bounds the caller.
    let boundaryTail=Promise.resolve();
    const freshBoundary=()=>{
      const next=boundaryTail.then(()=>{
        if(signal.aborted)fail("unavailable");
        return checkBoundary();
      });
      boundaryTail=next.catch(()=>{});
      return abortable(()=>next,signal);
    };
    // Abort is local cancellation, not proof of upstream completion.
    const poll=async()=>{
      if(stopped||signal.aborted)return;
      try{await freshBoundary();}
      catch(error){if(!stopped&&!signal.aborted){denial=error;controller.abort();}return;}
      if(!stopped&&!signal.aborted){timer=setTimeout(poll,ownerPollMs);timer.unref?.();}
    };
    if(fenced){timer=setTimeout(poll,ownerPollMs);timer.unref?.();}
    let response,scopeDenied=false;
    try {
      response = await abortable(()=>{
       try{requireSyntheticScope(ownerUid,body);}catch(error){scopeDenied=true;throw error;}
       const options = {
        method: "POST",
        headers: {
          Authorization: "Bearer " + secret,
          "Content-Type": "application/json"
        },
        body,
        redirect: "error",
        signal
       };
       // Synchronous notification immediately before invoking the transport,
       // after preflight and the abortable() signal check. Never infer remote
       // settlement from cancellation or from the invocation returning an error.
       onTransportStart?.();
       return transport(ENDPOINT,options);
      },signal,discardBody);
    } catch {
      if(denial)throw denial;
      if(scopeDenied)fail("permission-denied");
      fail("unavailable");
    } finally {
      // Best-effort: reduce lifetime of the credential variable.
      secret = undefined;
    }

    if(denial||signal.aborted){discardBody(response);if(denial)throw denial;fail("unavailable");}
    if(fenced){
      try{await freshBoundary();}catch(error){discardBody(response);throw denial||error;}
    }
    if (!response || !Number.isInteger(response.status) ||
        typeof response.ok !== "boolean" ||
        response.redirected !== false) {
      fail("invalid-provider-response");
    }
    if (!response.ok || response.status !== 200) {
      // Intentionally never read, return or log provider error body.
      discardBody(response);
      fail("unavailable", response.status);
    }

    let payload;
    try {
      payload = await readLimitedJson(response,signal);
    } catch (error) {
      if(denial)throw denial;
      if(signal.aborted)fail("unavailable");
      classifyInvalidProvider(error instanceof PolicyError
        ? error : new PolicyError("invalid-provider-response"), "transport-shape");
    }
    // Copy only independently validated numeric billing metadata before
    // semantic parsing or subsequent access checks can reject delivery.
    // Do not read a body already discarded by a revocation/abort boundary.
    const receipt=readTerminalReceipt(payload);
    if(receipt!==null)onObservedReceipt?.(receipt);
    // An HTTP 200 with status=incomplete is not a completed model answer.
    // xAI explicitly documents this possible result under output limits.
    if (payload?.status === "incomplete") {
      classifyInvalidProvider(new PolicyError("invalid-provider-response"),
        "incomplete");
    }
    let parsed;
    try {
      parsed = extractXaiText(payload, {
        structured: Boolean(interactionConfig)
      });
    } catch (error) {
      classifyInvalidProvider(error, "envelope");
    }
    // Preserve the distinction between an invalid provider envelope and a
    // response which passed transport but violates Reflect's application
    // contract. We never expose the JSON, prompts or exact rejected fields.
    let interaction = null;
    if (interactionConfig) {
      try {
        interaction = evidenceV2Enabled
          ? evidenceV2.parseInteraction(parsed.text, request.settings,
            request.classification, {
              message: checked.body.input[1].content,
              sourceTurnId: turnEvidence.sourceTurnId,
              evidence: turnEvidence.evidence
            })
          : parseInteraction(parsed.text, request.settings, request.classification);
      } catch (error) {
        classifyInvalidProvider(error, "interaction-contract");
      }
    }
    // Provider-reported receipt is authoritative when available; the
    // published token-rate projection is informational, never a charge.
    // A missing receipt remains null, never $0 or an estimated debit.
    const charge = readProviderCharge(payload.usage);
    if(denial)throw denial;
    if(signal.aborted)fail("unavailable");
    if(fenced){
      try{await freshBoundary();}catch(error){throw denial||error;}
    }
    if(denial)throw denial;
    if(signal.aborted)fail("unavailable");
    return Object.freeze({
      model: MODEL,
      ...charge,
      text: interaction ? interaction.answer : parsed.text,
      ...(interaction ? { interaction } : {}),
      ...(request.classification?.goalInstructor ? {goalInstructorVersion:"reflect.goal-instructor.v1"} : {}),
      usage: parsed.usage,
      estimatedUsdFromPublishedRates: estimatePublishedUsd(
        parsed.usage.inputTokens, parsed.usage.outputTokens
      )
    });
    } finally {
      stopped=true;
      clearTimeout(deadline);
      if(timer!==null)clearTimeout(timer);
    }
  }

  const adapter=Object.freeze({invoke});
  transportBoundaryAdapters.add(adapter);
  return adapter;
}

module.exports = {
  createXaiProviderAdapter, MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, hasTransportBoundary, prepareXaiRequest
};
