"use strict";
/**
 * Stage04H: Railway STAGING-only bridge. Authentication and consumable Firebase
 * App Check tokens precede the existing transactional Firestore budget gate.
 * No private content, tokens, credentials or upstream error bodies are logged.
 */
const http = require("node:http");
const { PolicyError, CAPACITY_CODES, capacityCode } = require("../ai/policy.cjs");
const { createHostedHandler } = require("../ai/hostedHandler.cjs");
const { createStagingEntitlementVerifier } = require("../ai/stagingEntitlement.cjs");
const { createXaiProviderProbe } = require("../ai/xaiProviderProbe.cjs");
const STAGE_PROJECT = "reflect-ai-staging";
const STAGE_APP_ID = "1:599679789981:web:d4d8743dbff0fe40af1d74";
const STAGE_ORIGIN = "https://reflect-ai-staging.web.app";
const PROTOTYPE_RUNTIME_PROFILE = "prototype-isolated-v1";
const SYNTHETIC_AI_KEY = "REFLECT_SYNTHETIC_AI_XAI_KEY";
const syntheticLaunchApprovals=new WeakSet();
const MAX_HTTP_BYTES = 4096;
const MAX_AUTH_HEADER = 8192;
const ERROR_STATUS = Object.freeze({
  "invalid-argument": 400, "permission-denied": 403,
  "unauthenticated": 401, "already-exists": 409,
  "resource-exhausted": 429, "context-capacity-exceeded": 413, "unavailable": 503,
  ...Object.fromEntries(CAPACITY_CODES.map(code=>[code,429])),
  "reauthentication-required": 401, "auth-permission-missing": 503,
  "auth-verification-unavailable": 503,
  "attestation-unavailable": 503,
  // A complete HTTP 200 from xAI is NOT evidence of a valid JSON envelope.
  // Give the user a safe category, never provider body, prompt or secrets.
  "invalid-provider-response": 502, "not-found": 404,
  "invalid-session-history": 400
});

function respond(res, status, data, origin = "") {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "vary": "Origin",
    ...(origin ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, X-Firebase-AppCheck, Content-Type",
      "access-control-max-age": "300"
    } : {})
  });
  res.end(JSON.stringify(data));
}

async function readSmallJson(req) {
  const length = Number(req.headers["content-length"]);
  if ((Number.isFinite(length) && length > MAX_HTTP_BYTES) ||
      req.headers["content-type"]?.split(";")[0]?.trim()?.toLowerCase() !== "application/json") {
    throw new PolicyError("invalid-argument");
  }
  let lengthRead = 0;
  const chunks = [];
  for await (const chunk of req) {
    lengthRead += chunk.length;
    if (lengthRead > MAX_HTTP_BYTES) throw new PolicyError("invalid-argument");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PolicyError("invalid-argument");
  }
}

// Only stable error *codes* cross this boundary; no raw SDK messages, UID or tokens.
function mapAuthError(error) {
  switch (error?.code) {
    case "auth/id-token-revoked":
      return new PolicyError("reauthentication-required");
    case "auth/id-token-expired":
    case "auth/invalid-id-token":
    case "auth/argument-error":
    case "auth/user-disabled":
    case "auth/user-not-found":
      return new PolicyError("unauthenticated");
    case "auth/insufficient-permission":
      return new PolicyError("auth-permission-missing");
    default:
      return new PolicyError("auth-verification-unavailable");
  }
}

function createRequestListener({
  ready, allowProvider, authorizeAccount, verifyAuth, verifyAppCheck,
  checkRuntime, checkProvider, handleReply,
  attemptRecoveryEnabled = false, handleAttemptStatus, handleRecoveryReply = null,
  contextReplyEnabled = false, handleContextReply = null,
  requireDeliveryActive = null
}) {
  if (typeof ready !== "function" || typeof allowProvider !== "function" ||
      typeof authorizeAccount !== "function" || typeof checkRuntime !== "function" ||
      typeof checkProvider !== "function" ||
      typeof verifyAuth !== "function" ||
      typeof verifyAppCheck !== "function" || typeof handleReply !== "function" ||
      (requireDeliveryActive !== null && typeof requireDeliveryActive !== "function") ||
      (handleRecoveryReply !== null && typeof handleRecoveryReply !== "function")) {
    throw Error("Stage04H requires explicit injected server dependencies");
  }
  if (contextReplyEnabled && typeof handleContextReply !== "function") {
    throw Error("M3d reply needs an explicit trusted server handler");
  }
  async function deliver(res,output,origin,uid){
    if(requireDeliveryActive){
      try{if(await requireDeliveryActive(uid)!==true)throw new PolicyError("permission-denied");}
      catch(error){throw new PolicyError(error instanceof PolicyError && error.code==="permission-denied"?"permission-denied":"unavailable");}
    }
    // No asynchronous gap between the last observed authorization and write.
    // This is not atomic with a remote revocation commit or socket delivery.
    return respond(res,200,output,origin);
  }
  return async (req, res) => {
    const origin = req.headers.origin;
    // GET health endpoints may carry tracking/query parameters added by a
    // browser link. Only health uses pathname; AI routes stay exact-match.
    const pathname = (req.url || "").split("?", 1)[0];
    if (req.method === "GET" && pathname === "/healthz") {
      return respond(res, 200, { status: "up", aiEnabled: ready() && allowProvider() });
    }
    if (origin !== STAGE_ORIGIN) {
      return respond(res, 403, { error: "forbidden" });
    }
    const diagnostics = req.url === "/v1/ai/diagnostics";
    const providerDiagnostics = req.url === "/v1/ai/provider-diagnostics";
    const attemptStatus = attemptRecoveryEnabled &&
      req.url === "/v1/ai/attempt-status";
    const recoveryReply = attemptRecoveryEnabled &&
      req.url === "/v1/ai/reply-recovery";
    const contextReply = contextReplyEnabled &&
      req.url === "/v1/ai/session-memory-reply";
    if (req.method === "OPTIONS" &&
        (req.url === "/v1/ai/reply" || diagnostics || providerDiagnostics ||
         attemptStatus || recoveryReply || contextReply)) {
      return respond(res, 204, {}, origin);
    }
    if (req.method !== "POST" ||
        (req.url !== "/v1/ai/reply" && !diagnostics && !providerDiagnostics &&
         !attemptStatus && !recoveryReply && !contextReply)) {
      return respond(res, 404, { error: "not-found" }, origin);
    }
    if (!ready()) {
      return respond(res, 503, { error: "ai-disabled" }, origin);
    }
    const bearer = req.headers.authorization || "";
    const appCheckToken = req.headers["x-firebase-appcheck"] || "";
    if (typeof bearer !== "string" || !bearer.startsWith("Bearer ") ||
        bearer.length > MAX_AUTH_HEADER || bearer.length < 30 ||
        typeof appCheckToken !== "string" ||
        appCheckToken.length < 20 || appCheckToken.length > MAX_AUTH_HEADER) {
      return respond(res, 401, { error: "unauthenticated" }, origin);
    }
    try {
      const data = await readSmallJson(req);
      if ((diagnostics || providerDiagnostics) &&
          (data === null || typeof data !== "object" ||
          Array.isArray(data) || Object.keys(data).length !== 0)) {
        throw new PolicyError("invalid-argument");
      }
      let auth;
      try {
        auth = await verifyAuth(bearer.slice(7));
      } catch (error) {
        throw mapAuthError(error);
      }
      let app;
      try {
        app = await verifyAppCheck(appCheckToken);
      } catch (error) {
        // A verified rejection (including a consumed token) is not an
        // infrastructure outage. Unknown verification failures stay 503.
        if (error instanceof PolicyError && error.code === "unauthenticated") {
          throw new PolicyError("unauthenticated");
        }
        throw new PolicyError("attestation-unavailable");
      }
      if (!auth?.uid || app?.appId !== STAGE_APP_ID || app?.alreadyConsumed !== false) {
        throw new PolicyError("unauthenticated");
      }
      // Current verified Firebase account + short-lived private entitlement;
      // no browser-supplied role or recurring Railway UID variable.
      if ((allowProvider() || diagnostics || providerDiagnostics || attemptStatus) &&
          !(await authorizeAccount(auth))) {
        throw new PolicyError("permission-denied");
      }
      // This diagnostics route tests the same signed Auth, consumable App Check,
      // private account entitlement and Firestore runtime gate, but NEVER invokes
      // the paid provider or reserves a request ID. No diary or message body.
      if (diagnostics) {
        const privateEnabled = await checkRuntime();
        return respond(res, 200, {
          status: !privateEnabled ? "runtime-disabled" :
            !allowProvider() ? "outbound-disabled" : "ready",
          model: "grok-4.3"
        }, origin);
      }
      if (providerDiagnostics) {
        // Owner-authorized read-only xAI GET /models; never /responses.
        // The process caches the safe status, never model data or secrets.
        const privateEnabled = await checkRuntime();
        const status = privateEnabled ? await checkProvider() : "runtime-disabled";
        return respond(res, 200, { status, model: "grok-4.3" }, origin);
      }
      if (attemptStatus) {
        // Read-only, zero-token/zero-dollar check. Signed Auth, consumed
        // App Check and approved account are required; never return text.
        if (typeof handleAttemptStatus !== "function") {
          throw new PolicyError("unavailable");
        }
        const result = await handleAttemptStatus(data, auth.uid);
        return await deliver(res,result,origin,auth.uid);
      }
      // A second independent, default-OFF egress gate protects real
      // credentials even if a private Firestore runtime flag were mis-set.
      // Only verified Firebase Auth + consumable App Check can reach here.
      if (!allowProvider()) {
        return respond(res, 503, { error: "provider-disabled" }, origin);
      }
      // Never fall back from the server-persisted recovery path to a
      // legacy paid request. Preserve the same final delivery guard.
      const selectedHandler = contextReply ? handleContextReply :
        recoveryReply ? handleRecoveryReply : handleReply;
      if (typeof selectedHandler !== "function") throw new PolicyError("unavailable");
      const output = await selectedHandler({
        auth: { uid: auth.uid },
        app: { appId: app.appId, alreadyConsumed: app.alreadyConsumed },
        data
      });
      return await deliver(res,output,origin,auth.uid);
    } catch (error) {
      // The provider adapter attaches only a numeric upstream HTTP status
      // as non-enumerable internal metadata. The exact user-facing category
      // is returned only after signed Auth + consumable App Check + ACL gate.
      // Never return raw xAI body, headers, prompts, secrets or internal trace.
      if (error instanceof PolicyError &&
          error.code === "unavailable" &&
          Number.isInteger(error.upstreamHttpStatus)) {
        const upstream = error.upstreamHttpStatus;
        const categories = Object.freeze({
          400: "xai-invalid-request", 401: "xai-unauthorized",
          403: "xai-forbidden", 404: "xai-endpoint-not-found",
          408: "xai-upstream-timeout", 413: "xai-request-too-large",
          422: "xai-invalid-request", 429: "xai-rate-limited"
        });
        const safe = categories[upstream] ||
          (upstream >= 500 ? "xai-upstream-error" : "xai-unavailable");
        // Numeric status only for the ambiguous request-shape failures.
        // The signed owner may inspect it in Network; no upstream body escapes.
        const requestStatus = upstream === 400 || upstream === 422
          ? { upstreamStatus: upstream } : {};
        return respond(res, 502, { error: safe, ...requestStatus }, origin);
      }
      const code = capacityCode(error) || (error instanceof PolicyError && Object.hasOwn(ERROR_STATUS,error.code)
        ? error.code : "internal");
      return respond(res, ERROR_STATUS[code] || 500,
        { error: code === "internal" ? "request-failed" : code }, origin);
    }
  };
}

// Isolated wiring candidate: only explicit trusted dependencies can exercise
// the privacy route in tests. Environment activation remains hard-blocked.
function createPrivacyDeletionRoute({ db, auth, appCheck, deleteField,
  projectId, locallyEnabled = false, accountFenceEnabled = false } = {}) {
  const { createTrustedSessionDeletion } = require("../privacy/provenanceRetentionDeletionAuth.cjs");
  return createTrustedSessionDeletion({
    db, auth, appCheck, deleteField, projectId, locallyEnabled, accountFenceEnabled
  });
}

// Single construction path for ordinary R7/R8 runtime and isolated SDK QA.
// Both handlers reserve against the same db/project ledger. An account-fenced
// runtime must never construct or fall back to the non-recoverable handler.
function createRailwayReplyHandlers({attemptRecoveryEnabled=false,evidenceV2Enabled=false,accountFenceEnabled=false,...options}){
  if(typeof accountFenceEnabled!=="boolean")throw Error("Invalid account fence option");
  if(evidenceV2Enabled&&!attemptRecoveryEnabled)throw Error("Evidence v2 requires recovery");
  if(accountFenceEnabled){
    if(attemptRecoveryEnabled!==true)throw Error("Account fence requires recovery");
    return {
      handleReply:async()=>{throw new PolicyError("permission-denied");},
      handleRecoveryReply:createHostedHandler({...options,accountFenceEnabled:true,attemptRecoveryEnabled:true,evidenceV2Enabled})
    };
  }
  return {
    handleReply:createHostedHandler({...options,accountFenceEnabled:false,attemptRecoveryEnabled:false,evidenceV2Enabled:false}),
    handleRecoveryReply:attemptRecoveryEnabled?createHostedHandler({...options,accountFenceEnabled:false,attemptRecoveryEnabled:true,evidenceV2Enabled}):null
  };
}

function assertPrototypeEnvironment(env=process.env) {
  for (const key of ["REFLECT_AI_ENABLED", "REFLECT_XAI_OUTBOUND_ENABLED",
    "REFLECT_CONTEXT_CONSENT_API_ENABLED", "REFLECT_CONTEXT_PREVIEW_API_ENABLED",
    "REFLECT_AI_SESSION_MEMORY_PREVIEW_ENABLED", "REFLECT_AI_SESSION_MEMORY_REPLY_ENABLED",
    "REFLECT_AI_ATTEMPT_RECEIPTS_ENABLED", "REFLECT_AI_EVIDENCE_V2_ENABLED",
    "REFLECT_AI_INTERACTION_V1_ENABLED", "REFLECT_ACCOUNT_FENCE_ENABLED",
    "REFLECT_GOAL_ACCEPTANCE_ENABLED", "REFLECT_SESSION_DELETION_ENABLED"]) {
    if (env[key] !== undefined && env[key] !== "no") {
      throw Error("conflicting-prototype-runtime-environment");
    }
  }
}

// Explicit asynchronous bootstrap for a coordinated release harness. No
// CLI/env-only activation, live request, provider credential or fallback.
// The caller must supply the exact project/app/origin and secret readers;
// never place either secret in VITE_ variables or the release manifest.
async function createPrototypeRuntimeFromCredentials(options){
  return createCoordinatedRuntimeFromCredentials(options,null);
}
async function createSyntheticAiRuntimeFromCredentials(options){
  const approval=verifySyntheticAiLaunch();
  return createCoordinatedRuntimeFromCredentials(options,approval);
}
async function createCoordinatedRuntimeFromCredentials({
  projectId, appId, origin, readCredential, readProvenance, loadSdk
} = {},approval) {
  let clients;
  try {
    if (projectId !== STAGE_PROJECT || appId !== STAGE_APP_ID || origin !== STAGE_ORIGIN ||
        typeof readCredential !== "function" || typeof readProvenance !== "function" ||
        (loadSdk !== undefined && typeof loadSdk !== "function")) throw Error("invalid");
    assertPrototypeEnvironment();
    if(approval===null&&Object.hasOwn(process.env,SYNTHETIC_AI_KEY))throw Error("invalid");
    if(approval!==null&&!isSyntheticAiLaunchApproval(approval))throw Error("invalid");
    const raw = await readProvenance();
    if (typeof raw !== "string" || !raw || raw.length > 4096) throw Error("invalid");
    const parsed = JSON.parse(raw);
    if (!parsed || Object.keys(parsed).sort().join(",") !== "activeKeyId,keys" ||
        !Array.isArray(parsed.keys) || parsed.keys.length < 1 || parsed.keys.length > 8)
      throw Error("invalid");
    const provenance = {activeKeyId:parsed.activeKeyId,keys:parsed.keys.map(entry=>{
      if (!entry || Object.keys(entry).sort().join(",") !== "keyBase64url,keyId" ||
          typeof entry.keyBase64url !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(entry.keyBase64url))
        throw Error("invalid");
      const key = Buffer.from(entry.keyBase64url,"base64url");
      if (key.length !== 32 || key.toString("base64url") !== entry.keyBase64url) throw Error("invalid");
      return {keyId:entry.keyId,key};
    })};
    // Validate signing material before reading or initializing Firebase.
    require("../ai/recommendationProvenanceKeyring.cjs").createProvenanceKeyring(provenance);
    const credentialRaw = await readCredential();
    if (typeof credentialRaw !== "string" || !credentialRaw || credentialRaw.length > 65536)
      throw Error("invalid");
    const credential = JSON.parse(credentialRaw);
    const {initializePrivacyFirebaseClients} = require("./privacyFirebaseSdk.cjs");
    clients = await initializePrivacyFirebaseClients({locallyEnabled:true,projectId,credential,
      ...(loadSdk === undefined ? {} : {loadSdk})});
    const options={
      locallyEnabled:true,projectId,appId,origin,db:clients.db,auth:clients.auth,
      appCheck:clients.appCheck,deleteField:clients.deleteField,provenance
    };
    const dispatch=approval===null?createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:options}):
      require("./accountRuntimeCandidate.cjs").createAccountRuntimeHostedCandidate(options,approval);
    let disposed = false;
    return Object.freeze({
      dispatch(req,res) {
        if (disposed) return respond(res,503,{error:"unavailable"});
        return dispatch(req,res);
      },
      async dispose() {
        if (disposed) return;
        disposed = true;
        try { await clients.dispose(); }
        catch { throw Error("prototype-runtime-unavailable"); }
      }
    });
  } catch {
    if (typeof clients?.dispose === "function") {
      try { await clients.dispose(); } catch { /* no raw SDK errors */ }
    }
    throw Error("prototype-runtime-unavailable");
  }
}

function createRuntime({ profile = "legacy", prototypeOptions = null } = {}) {
  if(Object.hasOwn(process.env,SYNTHETIC_AI_KEY)||Object.hasOwn(process.env,"REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE")||hasDirectoryCutover(process.env))throw Error("synthetic-ai-requires-explicit-launch");
  if (process.env.REFLECT_ACCOUNT_FENCE_ENABLED === "yes") {
    throw Error("AD3 account fence activation blocked pending coordinated review");
  }
  // R139 privacy lifecycle has not passed activation review. Refuse even an
  // accidentally configured flag; no secret loading or live route yet.
  if (process.env.REFLECT_GOAL_ACCEPTANCE_ENABLED === "yes") {
    throw Error("R139 goal acceptance activation blocked pending privacy review");
  }
  if (process.env.REFLECT_SESSION_DELETION_ENABLED === "yes") {
    throw Error("R139 session deletion activation blocked pending privacy review");
  }
  // Single runtime composition entry. This branch is callable explicitly
  // by a trusted in-process integration harness; no environment-only switch
  // or CLI activation is permitted until Rules/build/operator alignment.
  if (profile === PROTOTYPE_RUNTIME_PROFILE) {
    const keys = new Set(["locallyEnabled", "projectId", "appId", "origin", "db",
      "auth", "appCheck", "deleteField", "provenance", "clock"]);
    if (!prototypeOptions || prototypeOptions.locallyEnabled !== true ||
        Object.keys(prototypeOptions).some(key => !keys.has(key))) {
      throw Error("unsafe-prototype-runtime-options");
    }
    // Never compose the legacy provider-capable branch or accept ambiguous
    // legacy configuration. No secret env is read in this path.
    assertPrototypeEnvironment();
    const { createAccountRuntimeCandidate } = require("./accountRuntimeCandidate.cjs");
    return createAccountRuntimeCandidate(prototypeOptions);
  }
  if (profile !== "legacy" || prototypeOptions !== null) {
    throw Error("unknown-runtime-profile");
  }
  const enabled = process.env.REFLECT_AI_ENABLED === "yes";
  const outboundEnabled = process.env.REFLECT_XAI_OUTBOUND_ENABLED === "yes";
  // This is distinct from the paid Grok toggle and OFF unless explicitly approved.
  const consentEnabled = process.env.REFLECT_CONTEXT_CONSENT_API_ENABLED === "yes";
  // Separate read-only preview gate; OFF independently of consent grants.
  const previewEnabled = process.env.REFLECT_CONTEXT_PREVIEW_API_ENABLED === "yes";
  // M3d owner-scoped transcript inspection; independent of old preview rollback.
  // Must stay OFF until a separate staging release and signed browser acceptance.
  const memoryPreviewEnabled =
    process.env.REFLECT_AI_SESSION_MEMORY_PREVIEW_ENABLED === "yes";
  // Paid context transport: independent opt-in, remains OFF on all live hosts.
  const contextReplyEnabled =
    process.env.REFLECT_AI_SESSION_MEMORY_REPLY_ENABLED === "yes";
  // Isolated recovery receipts. OFF independent of Grok, consent and preview.
  const attemptRecoveryEnabled =
    process.env.REFLECT_AI_ATTEMPT_RECEIPTS_ENABLED === "yes";
  // M5b: versioned structured response is strictly server-owned and
  // OFF independently of the already working M4 production path.
  const evidenceV2Enabled =
    process.env.REFLECT_AI_EVIDENCE_V2_ENABLED === "yes";
  const valid = process.env.REFLECT_AI_APPROVED_PROJECT === STAGE_PROJECT &&
    process.env.REFLECT_AI_APP_CHECK_APP_ID === STAGE_APP_ID &&
    process.env.REFLECT_AI_ALLOWED_ORIGIN === STAGE_ORIGIN;
  if (enabled && !valid) throw Error("Stage04H refuses unsafe Firebase project/app/origin");
  if (outboundEnabled && (!enabled || !valid)) throw Error("Stage04H refuses xAI egress without trusted staging runtime");
  if (consentEnabled && (!enabled || !valid)) {
    throw Error("Context consent API requires isolated, authenticated staging runtime");
  }
  if (previewEnabled && (!enabled || !valid || !consentEnabled)) {
    throw Error("Context preview API requires trusted staging and active consent API");
  }
  if (attemptRecoveryEnabled && (!enabled || !valid)) {
    throw Error("AI recovery requires exact isolated staging project/app/origin");
  }
  if (memoryPreviewEnabled &&
      (!enabled || !valid || !consentEnabled || !attemptRecoveryEnabled ||
       process.env.REFLECT_AI_INTERACTION_V1_ENABLED !== "yes")) {
    throw Error("M3d preview needs approved staging consent, receipts and structured AI");
  }
  if (evidenceV2Enabled &&
      (!enabled || !valid || !attemptRecoveryEnabled ||
       process.env.REFLECT_AI_INTERACTION_V1_ENABLED !== "yes")) {
    throw Error("M5b evidence v2 requires trusted staging, receipts and structured AI");
  }
  if (contextReplyEnabled &&
      (!enabled || !valid || !memoryPreviewEnabled ||
       !consentEnabled || !attemptRecoveryEnabled ||
       process.env.REFLECT_AI_INTERACTION_V1_ENABLED !== "yes")) {
    throw Error("M3d reply needs approved staging preview, consent, receipts and structured AI");
  }
  let verifyAuth = async () => { throw new Error("AI disabled"); };
  let verifyAppCheck = async () => { throw new Error("AI disabled"); };
  let authorizeAccount = async () => false;
  let checkRuntime = async () => false;
  let checkProvider = async () => "provider-unavailable";
  let handleReply = async () => { throw new Error("AI disabled"); };
  let handleRecoveryReply = null;
  let handleContextReply = null;
  let handleAttemptStatus = async () => { throw new Error("AI disabled"); };
  let consentRoute = null;
  let previewRoute = null;
  let memoryPreviewRoute = null;
  let ready = false;
  if (enabled) {
    const secretJson = process.env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON || "";
    const providerKey = process.env.REFLECT_XAI_KEY || "";
    if (!secretJson || !providerKey) throw Error("Stage04H missing required server-only credentials");
    const credentialJson = JSON.parse(secretJson);
    if (credentialJson.project_id !== STAGE_PROJECT ||
        credentialJson.type !== "service_account") {
      throw Error("Stage04H rejects credentials for any other Firebase project");
    }
    const { initializeApp, cert } = require("firebase-admin/app");
    const { getAuth } = require("firebase-admin/auth");
    const { getAppCheck } = require("firebase-admin/app-check");
    const { getFirestore } = require("firebase-admin/firestore");
    const app = initializeApp({
      credential: cert(credentialJson), projectId: STAGE_PROJECT
    });
    const db = getFirestore(app);
    const handlerOptions = {
      db, projectId: STAGE_PROJECT, appId: STAGE_APP_ID,
      readSecret: () => providerKey, transport: fetch,
      interactionEnabled: process.env.REFLECT_AI_INTERACTION_V1_ENABLED === "yes"
    };
    const handlers = createRailwayReplyHandlers({
      ...handlerOptions, attemptRecoveryEnabled, evidenceV2Enabled
    });
    handleRecoveryReply = handlers.handleRecoveryReply;
    authorizeAccount = createStagingEntitlementVerifier({
      db, projectId: STAGE_PROJECT, getUser: uid => getAuth(app).getUser(uid)
    });
    checkProvider = createXaiProviderProbe({ readSecret: () => providerKey, transport: fetch });
    checkRuntime = async () => {
      const snapshot = await db.collection("_reflectAiPrivate")
        .doc("reflect-8fdc8").collection("runtimeFlags").doc("ai").get();
      return snapshot.exists && snapshot.data()?.enabled === true;
    };
    verifyAuth = token => getAuth(app).verifyIdToken(token, true);
    // A shared atomic Firestore replay ledger protects all Railway endpoints,
    // independently of Firebase's consumed marker. Never store the raw token.
    const { createAppCheckReplayGuard } = require("./appCheckReplayGuard.cjs");
    const replayGuard = createAppCheckReplayGuard({
      db, projectId: STAGE_PROJECT
    });
    verifyAppCheck = async token => {
      const result = await getAppCheck(app).verifyToken(token, { consume: true });
      if (result.alreadyConsumed !== false) return result;
      const firstUse = await replayGuard.consume(token, result);
      // Preserve the SDK response shape; every route checks this marker.
      return firstUse ? result : { ...result, alreadyConsumed: true };
    };
    handleReply = handlers.handleReply;
    if (attemptRecoveryEnabled) {
      const { createAiTurnRecovery, validateStatusBody } =
        require("../ai/aiTurnRecovery.cjs");
      const receipts = createAiTurnRecovery({ db, projectId: STAGE_PROJECT });
      handleAttemptStatus = async (data, uid) => {
        const target = validateStatusBody(data);
        return receipts.status({ ...target, uid });
      };
    }
    // No new API exists unless the owner deliberately opts into an isolated
    // staging deployment AND sets the dedicated server-only feature flag.
    // The existing AI reply handler remains strictly one-message-only.
    if (consentEnabled) {
      const { createContextConsentStore } = require("../privacy/contextConsent.cjs");
      const { createConsentHttpListener } = require("../privacy/contextConsentHttp.cjs");
      const consentStore = createContextConsentStore({ db, projectId: STAGE_PROJECT });
      consentRoute = createConsentHttpListener({
        verifyAuth, verifyAppCheck, authorizeAccount,
        execute: (command, principal) => consentStore.execute(command, principal),
        list: principal => consentStore.list(principal)
      });
      if (contextReplyEnabled) {
        const { createMemoryReplyHandler } = require("../ai/memoryReply.cjs");
        handleContextReply = createMemoryReplyHandler({
          db, projectId: STAGE_PROJECT, appId: STAGE_APP_ID,
          readSecret: () => providerKey, transport: fetch, consentStore,
          evidenceV2Enabled
        });
      }
      if (memoryPreviewEnabled) {
        const { createSessionMemoryAdapter } = require("../ai/sessionMemory.cjs");
        const { createSessionMemoryPreviewHttpListener } =
          require("../ai/sessionMemoryPreviewHttp.cjs");
        const { createPreviewQuota } = require("../privacy/contextPreviewQuota.cjs");
        const memory = createSessionMemoryAdapter({
          db, consentStore, projectId: STAGE_PROJECT
        });
        const quota = createPreviewQuota({ db, projectId: STAGE_PROJECT });
        memoryPreviewRoute = createSessionMemoryPreviewHttpListener({
          verifyAuth, verifyAppCheck, authorizeAccount,
          rateLimit: uid => quota.consume(uid),
          preview: args => memory.preview(args)
        });
      }
      if (previewEnabled) {
        const { createSessionContextPreview } = require("../privacy/sessionContextPreview.cjs");
        const { createPreviewQuota } = require("../privacy/contextPreviewQuota.cjs");
        const { createPreviewHttpListener } = require("../privacy/contextPreviewHttp.cjs");
        const bounded = createSessionContextPreview({
          db, consentStore, projectId: STAGE_PROJECT
        });
        const quota = createPreviewQuota({ db, projectId: STAGE_PROJECT });
        previewRoute = createPreviewHttpListener({
          verifyAuth, verifyAppCheck, authorizeAccount,
          rateLimit: uid => quota.consume(uid),
          preview: args => bounded.preview(args)
        });
      }
    }
    ready = true;
  }
  const aiRoute = createRequestListener({
    ready: () => ready, allowProvider: () => outboundEnabled,
    authorizeAccount, checkRuntime, checkProvider,
    verifyAuth, verifyAppCheck, handleReply,
    attemptRecoveryEnabled, handleAttemptStatus, handleRecoveryReply,
    contextReplyEnabled, handleContextReply
  });
  return createRuntimeDispatcher({ aiRoute, consentRoute, previewRoute, memoryPreviewRoute });
}

// No environment or credential access in the dispatcher. Privacy route
// composition can be verified without enabling AI or loading provider secrets.
function createRuntimeDispatcher({ aiRoute, consentRoute = null, previewRoute = null,
  memoryPreviewRoute = null, deletionRoute = null, goalRoute = null, accountDeletionRoute = null, directoryRoute = null }) {
  if (typeof aiRoute !== "function" ||
      ![consentRoute, previewRoute, memoryPreviewRoute, deletionRoute, goalRoute, accountDeletionRoute, directoryRoute].every(
        route => route === null || typeof route === "function")) {
    throw Error("invalid runtime routes");
  }
  return (req, res) => {
    if (accountDeletionRoute && ["/v1/privacy/account-deletion","/v1/privacy/account-deletion/status"].includes(req.url)) {
      return accountDeletionRoute(req,res);
    }
    if (directoryRoute && req.url === "/v1/privacy/session-directory") {
      return directoryRoute(req,res);
    }
    if (deletionRoute && req.url === "/v1/privacy/session-deletion") {
      return deletionRoute(req, res);
    }
    if (goalRoute && req.url === "/v1/ai/goal-acceptance") {
      return goalRoute(req, res);
    }
    // Exact route match; no wildcard routes, query strings, or fallthrough.
    if (consentRoute && req.url === "/v1/privacy/context-consent") {
      return consentRoute(req, res);
    }
    if (previewRoute && req.url === "/v1/privacy/context-preview") {
      return previewRoute(req, res);
    }
    if (memoryPreviewRoute && req.url === "/v1/ai/session-memory-preview") {
      return memoryPreviewRoute(req, res);
    }
    return aiRoute(req, res);
  };
}

// Explicit hosted entry: a deployment operator must supply the exact
// owner-built manifest and separately approve its source and bytes. This
// checks local consistency, not actual published Rules or operator IAM.
function verifyPrototypeLaunch(env=process.env,nodeVersion=process.version) {
  try {
    if(hasDirectoryCutover(env))throw Error('invalid');
    return verifyOwnerArtifact(env,nodeVersion,false);
  } catch { throw Error("prototype-launch-refused"); }
}
// Artifact identity check only. This does NOT authorize a hosted launch,
// read a provider key, or activate a provider-capable runtime.
function verifySyntheticAiOwnerArtifact(env=process.env,nodeVersion=process.version) {
  try {
    if(hasDirectoryCutover(env))throw Error('invalid');
    return verifyOwnerArtifact(env,nodeVersion,true);
  } catch { throw Error("synthetic-ai-artifact-refused"); }
}
// Exact artifact checks remain the default for release verification, the
// provider-free profile and temporary pilot scopes. Only the explicitly
// authorized persistent staging owner policy uses the historical anchor.
function verifyOwnerArtifact(env,nodeVersion,syntheticAI,persistentOwner=false) {
    assertPrototypeEnvironment(env);
    if ((!syntheticAI&&Object.hasOwn(env,SYNTHETIC_AI_KEY)) || env.REFLECT_XAI_KEY !== undefined ||
        env.REFLECT_AI_APPROVED_PROJECT !== STAGE_PROJECT ||
        env.REFLECT_AI_APP_CHECK_APP_ID !== STAGE_APP_ID ||
        env.REFLECT_AI_ALLOWED_ORIGIN !== STAGE_ORIGIN ||
        nodeVersion !== "v22.23.5") throw Error("invalid");
    const source=env.RAILWAY_GIT_COMMIT_SHA;
    const prefix=syntheticAI?"REFLECT_SYNTHETIC_AI_RELEASE_":"REFLECT_PROTOTYPE_RELEASE_";
    const anchor=env[prefix+"APPROVED_SHA"];
    if (!/^[a-f0-9]{40}$/.test(source||"") ||
        !/^[a-f0-9]{40}$/.test(anchor||"") ||
        (persistentOwner&&!syntheticAI) ||
        (!persistentOwner&&anchor!==source)) throw Error("invalid");
    const raw=env[prefix+"MANIFEST"];
    const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
    if(typeof raw!=="string"||raw.length>16384||
       hash(raw)!==env[prefix+"MANIFEST_SHA256"])throw Error("invalid");
    const manifest=JSON.parse(raw);
    const {PROTOTYPE_FLAGS,SYNTHETIC_AI_PROFILE,SYNTHETIC_AI_FLAGS,checkPrototypeRulesConfig}=require("../../scripts/staging-release-guard.cjs");
    const profile=syntheticAI?SYNTHETIC_AI_PROFILE:PROTOTYPE_RUNTIME_PROFILE;
    const flags=syntheticAI?SYNTHETIC_AI_FLAGS:PROTOTYPE_FLAGS;
    if(manifest.profile!==profile||manifest.deployable!==false||
       manifest.sourceHead!==anchor||manifest.publicConfigKind!=="owner-public-config"||
       manifest.toolchain?.node!==nodeVersion||manifest.toolchain?.npm!=="10.9.9"||
       !/^[a-f0-9]{64}$/.test(manifest.publicConfigSha256||"")||
       !/^[a-f0-9]{64}$/.test(manifest.distSha256||"")||
       !Number.isSafeInteger(manifest.distFiles)||manifest.distFiles<1)throw Error("invalid");
    const root=require("node:path").resolve(__dirname,"../..");
    const read=file=>require("node:fs").readFileSync(require("node:path").join(root,file));
    const rules="tests/staging/firestore.prototype-isolation.candidate.rules";
    if(manifest.rulesPath!==rules||manifest.rulesConfigPath!=="firebase.prototype-rules.json")throw Error("invalid");
    for(const [field,file] of Object.entries({rulesSha256:rules,rulesConfigSha256:"firebase.prototype-rules.json",
      hostingConfigSha256:"firebase.staging.json",railwayEntrySha256:"server/railway/index.cjs",
      railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",
      lockSha256:"package-lock.json",serverPackageSha256:"server/package.json",
      serverLockSha256:"server/package-lock.json"})){
      // The persistent grant binds the original deployment manifest, not
      // future code/lock bytes. CI qualifies each new commit independently.
      // Retain the exact Rules and Hosting isolation configuration boundary.
      if(typeof manifest[field]!=="string"||!/^[a-f0-9]{64}$/.test(manifest[field]))throw Error("invalid");
      const isolationField=["rulesSha256","rulesConfigSha256","hostingConfigSha256"].includes(field);
      if((!persistentOwner||isolationField)&&manifest[field]!==hash(read(file)))throw Error("invalid");
    }
    checkPrototypeRulesConfig(JSON.parse(read("firebase.prototype-rules.json")));
    if(!manifest.flags||Object.keys(manifest.flags).length!==Object.keys(flags).length||
       !Object.entries(flags).every(([key,value])=>manifest.flags[key]===value))throw Error("invalid");
    return source;
}
// Separate owner-approved scope, not an independent provider spending cap.
// This verifies local configuration identity only. External billing/identity
// evidence and scoped operator release approval are required before staging.
const DIRECTORY_CUTOVER_PREFIX="REFLECT_SESSION_DIRECTORY_RELEASE_";
function hasDirectoryCutover(env){
  return Object.keys(env).some(key=>key.startsWith(DIRECTORY_CUTOVER_PREFIX));
}
// An explicit migration binding is additional to (never a replacement for)
// the existing persistent owner grant. The exact new source/manifest and
// operator approval hashes are local consistency evidence, not proof of
// live Firebase Rules, Hosting bytes, IAM or successful preflight.
function verifyDirectoryCutover(env,nodeVersion,source){
  const p=DIRECTORY_CUTOVER_PREFIX;
  const fields=["MANIFEST","MANIFEST_SHA256","APPROVAL","APPROVAL_SHA256"];
  if(Object.keys(env).filter(k=>k.startsWith(p)).sort().join(",")!==
     fields.map(k=>p+k).sort().join(","))throw Error("invalid");
  const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
  const raw=env[p+"MANIFEST"],approvalRaw=env[p+"APPROVAL"];
  if(typeof raw!=="string"||raw.length>16384||
     typeof approvalRaw!=="string"||approvalRaw.length>4096||
     hash(raw)!==env[p+"MANIFEST_SHA256"]||hash(approvalRaw)!==env[p+"APPROVAL_SHA256"])
    throw Error("invalid");
  const m=JSON.parse(raw),a=JSON.parse(approvalRaw);
  const {SESSION_DIRECTORY_OWNER_PROFILE,SESSION_DIRECTORY_FLAGS,SESSION_DIRECTORY_RULES,
    SESSION_DIRECTORY_RULES_CONFIG,checkDirectoryRulesConfig}=require("../../scripts/staging-release-guard.cjs");
  if(!a||Object.keys(a).sort().join(",")!=="manifestSha256,mode,priorScopeSha256,sourceHead"||
     a.mode!=="session-directory-cutover-v1"||a.sourceHead!==source||
     a.manifestSha256!==env[p+"MANIFEST_SHA256"]||
     a.priorScopeSha256!==env.REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256)
    throw Error("invalid");
  if(!m||m.profile!==SESSION_DIRECTORY_OWNER_PROFILE||m.deployable!==false||
     m.sourceHead!==source||m.publicConfigKind!=="owner-public-config"||
     m.toolchain?.node!==nodeVersion||m.toolchain?.npm!=="10.9.9"||
     !/^[a-f0-9]{64}$/.test(m.publicConfigSha256||"")||
     !/^[a-f0-9]{64}$/.test(m.distSha256||"")||
     !Number.isSafeInteger(m.distFiles)||m.distFiles<1||
     m.rulesPath!==SESSION_DIRECTORY_RULES||m.rulesConfigPath!==SESSION_DIRECTORY_RULES_CONFIG||
     !m.flags||Object.keys(m.flags).length!==Object.keys(SESSION_DIRECTORY_FLAGS).length||
     !Object.entries(SESSION_DIRECTORY_FLAGS).every(([key,value])=>m.flags[key]===value))
    throw Error("invalid");
  const root=require("node:path").resolve(__dirname,"../..");
  const read=file=>require("node:fs").readFileSync(require("node:path").join(root,file));
  for(const [field,file] of Object.entries({
    rulesSha256:SESSION_DIRECTORY_RULES,rulesConfigSha256:SESSION_DIRECTORY_RULES_CONFIG,
    hostingConfigSha256:"firebase.staging.json",railwayEntrySha256:"server/railway/index.cjs",
    railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",
    lockSha256:"package-lock.json",serverPackageSha256:"server/package.json",serverLockSha256:"server/package-lock.json",
    directoryClientSha256:"src/api/sessionDirectoryService.js",
    directorySubscriptionSha256:"src/hooks/sessionDirectorySubscription.js",
    directoryExportSha256:"src/security/ownerDataExport.js",
    directoryTransportSha256:"server/privacy/provenanceRetentionDeletionHttp.cjs",
    directoryRetentionSha256:"server/privacy/provenanceRetention.cjs",
    directoryQuotaSha256:"server/privacy/contextPreviewQuota.cjs",
    directoryPersistenceSha256:"src/features/Sessions/sessionPersistence.js",
    directoryHookSha256:"src/hooks/useFirestore.js",
    releaseGuardSha256:"scripts/staging-release-guard.cjs"})){
    if(m[field]!==hash(read(file)))throw Error("invalid");
  }
  checkDirectoryRulesConfig(JSON.parse(read(SESSION_DIRECTORY_RULES_CONFIG)));
  return Object.freeze({sourceHead:source,manifestSha256:a.manifestSha256});
}
function verifySyntheticAiLaunch(env=process.env,nodeVersion=process.version,now=Date.now()){
  try{
    const raw=env.REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE;
    const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
    if(typeof raw!=="string"||raw.length>4096||
       hash(raw)!==env.REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256||
       !Object.hasOwn(env,SYNTHETIC_AI_KEY)||
       !Number.isSafeInteger(now)||now<0)throw Error("invalid");
    for(const name of ["FIRESTORE_EMULATOR_HOST","FIREBASE_AUTH_EMULATOR_HOST",
       "FIREBASE_APPCHECK_DEBUG_TOKEN","FIREBASE_STORAGE_EMULATOR_HOST","REFLECT_R139_EMULATOR"])
      if(Object.hasOwn(env,name))throw Error("invalid");
    const s=JSON.parse(raw);
    if(!s||s.sourceHead!==env.REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA||
       s.manifestSha256!==env.REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256||
       typeof s.uid!=="string"||!/^[A-Za-z0-9_-]{6,128}$/.test(s.uid))throw Error("invalid");
    const keys=Object.keys(s).sort().join(",");
    let scope;
    // The existing, hash-verified owner-on-demand grant is durable across
    // ordinary staging code releases. Its historical anchor stays intact.
    // This is not a fallback from a failed or expired temporary approval.
    const persistent=keys==="manifestSha256,mode,sourceHead,uid"&&s.mode==="owner-on-demand-v1";
    const source=verifyOwnerArtifact(env,nodeVersion,true,persistent);
    if(hasDirectoryCutover(env)&&!persistent)throw Error('invalid');
    const directoryCutover=hasDirectoryCutover(env)?verifyDirectoryCutover(env,nodeVersion,source):null;
    if(persistent){
      scope=Object.freeze({uid:s.uid,mode:s.mode});
    }else{
      if(keys!=="bodySha256,expiresAtMs,manifestSha256,sourceHead,uid"||
         !Number.isSafeInteger(s.expiresAtMs)||s.expiresAtMs<=now||s.expiresAtMs-now>3600000||
         !Array.isArray(s.bodySha256)||s.bodySha256.length<1||s.bodySha256.length>5||
         s.bodySha256.some(h=>typeof h!=="string"||!/^[a-f0-9]{64}$/.test(h))||
         new Set(s.bodySha256).size!==s.bodySha256.length)throw Error("invalid");
      scope=Object.freeze({uid:s.uid,expiresAtMs:s.expiresAtMs,bodySha256:Object.freeze([...s.bodySha256])});
    }
    const approval=Object.freeze({source,scope,...(directoryCutover?{directoryCutover}:{})});
    syntheticLaunchApprovals.add(approval);
    return approval;
  }catch{throw Error("synthetic-ai-launch-refused");}
}
function isSyntheticAiLaunchApproval(value){
  return syntheticLaunchApprovals.has(value);
}
// No Admin preview/recovery egress via direct HTTP requests in the hosted
// isolated profile. Preserve the in-process test composition and legacy CLI.
const PROTOTYPE_HOSTED_ROUTES=Object.freeze(["/v1/privacy/session-directory","/v1/privacy/session-deletion","/v1/privacy/context-consent","/v1/ai/goal-acceptance"]);
function createPrototypeHostedListener(dispatch) {
  return createHostedRouteBoundary(dispatch,PROTOTYPE_HOSTED_ROUTES);
}
// Candidate HTTP boundary only. No CLI entry, credential access or provider
// activation is authorized by constructing this wrapper.
function createSyntheticAiHostedListener(dispatch) {
  return createHostedRouteBoundary(dispatch,[...PROTOTYPE_HOSTED_ROUTES,
    "/v1/ai/diagnostics","/v1/ai/attempt-status","/v1/ai/reply-recovery",
    "/v1/ai/session-memory-preview","/v1/ai/session-memory-reply"]);
}
function createHostedRouteBoundary(dispatch,allowed) {
  if(typeof dispatch!=="function")throw Error("prototype-launch-refused");
  const routes=new Set(allowed);
  return async (req,res)=>{
    if(req.url==="/healthz"&&req.method==="GET")return dispatch(req,res);
    if(routes.has(req.url)&&(req.method==="POST"||req.method==="OPTIONS"))return dispatch(req,res);
    return respond(res,404,{error:"not-found"});
  };
}
// Explicit operator command, never a public route or normal startup side
// effect. Reuse the existing verified persistent owner grant, no arbitrary
// UID argument, no provider initialization, no database writes.
async function inspectSessionDirectoryForApprovedOwner({approval,readCredential,loadSdk}={}){
  if(!isSyntheticAiLaunchApproval(approval)||approval.scope.mode!=="owner-on-demand-v1"||
     typeof readCredential!=="function"||(loadSdk!==undefined&&typeof loadSdk!=="function"))
    throw Error("directory-preflight-refused");
  let clients;
  try{
    const raw=await readCredential();
    if(typeof raw!=="string"||!raw||raw.length>65536)throw Error("invalid");
    clients=await require("./privacyFirebaseSdk.cjs").initializePrivacyFirebaseClients({
      locallyEnabled:true,projectId:STAGE_PROJECT,credential:JSON.parse(raw),
      ...(loadSdk===undefined?{}:{loadSdk})
    });
    const retention=require("../privacy/provenanceRetention.cjs").createProvenanceRetention({
      db:clients.db,projectId:STAGE_PROJECT,deleteField:clients.deleteField,accountFenceEnabled:true
    });
    return await retention.inspectSessionDirectoryReadiness({uid:approval.scope.uid});
  }catch{throw Error("directory-preflight-refused");}
  finally{if(clients)await clients.dispose();}
}
async function startPrototype(port,syntheticAI=false) {
  const source=syntheticAI?verifySyntheticAiLaunch().source:verifyPrototypeLaunch();
  const runtime=await (syntheticAI?createSyntheticAiRuntimeFromCredentials:createPrototypeRuntimeFromCredentials)({
    projectId:STAGE_PROJECT,appId:STAGE_APP_ID,origin:STAGE_ORIGIN,
    readCredential:()=>process.env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON,
    readProvenance:()=>process.env.REFLECT_PROTOTYPE_PROVENANCE_JSON
  });
  const listener=(syntheticAI?createSyntheticAiHostedListener:createPrototypeHostedListener)(runtime.dispatch);
  const server=http.createServer((req,res)=>{
    Promise.resolve(listener(req,res)).catch(()=>{
      if(!res.headersSent)respond(res,503,{error:"unavailable"});
      else res.destroy();
    });
  });
  server.requestTimeout=30000;
  server.headersTimeout=10000;
  try {
    await new Promise((resolve,reject)=>{
      server.once("error",reject);
      server.listen(port,"0.0.0.0",resolve);
    });
  } catch {
    await runtime.dispose();
    throw Error("prototype-launch-refused");
  }
  let closing=false;
  const stop=()=>{
    if(closing)return;
    closing=true;
    server.close(()=>runtime.dispose().catch(()=>{process.exitCode=1;}));
    setTimeout(()=>{server.closeAllConnections();},10000).unref();
  };
  process.once("SIGTERM",stop);
  process.once("SIGINT",stop);
  process.stdout.write((syntheticAI?"REFLECT_SYNTHETIC_AI_RUNTIME_SOURCE=":"REFLECT_PROTOTYPE_RUNTIME_SOURCE=")+source+"\n");
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw Error("Invalid PORT");
  }
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==="--inspect-session-directory"){
    Promise.resolve().then(()=>{
      const approval=verifySyntheticAiLaunch();
      if(process.env.REFLECT_STAGING_EXPECTED_SHA!==approval.source)throw Error("invalid");
      return inspectSessionDirectoryForApprovedOwner({approval,
        readCredential:()=>process.env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON});
    }).then(result=>{
      process.stdout.write("C1_S3_DIRECTORY_PREFLIGHT="+JSON.stringify(result)+"\\n");
      if(result.status!=="ready-observed")process.exitCode=2;
    }).catch(()=>{process.stderr.write("directory-preflight-refused\\n");process.exitCode=1;});
  } else if(args.length===1&&args[0]==="--prototype-isolated-v1") {
    startPrototype(port).catch(()=>{process.stderr.write("prototype-launch-refused\n");process.exitCode=1;});
  } else if(args.length===1&&args[0]==="--synthetic-ai-qa-v1"){
    startPrototype(port,true).catch(()=>{process.stderr.write("synthetic-ai-launch-refused\n");process.exitCode=1;});
  } else {
  if(args.length!==0)throw Error("unknown-runtime-command");
  const server = http.createServer(createRuntime());
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write("Reflect Stage04H staging API listening; no request bodies logged.\n");
  });
  }
}
module.exports = { inspectSessionDirectoryForApprovedOwner, verifyPrototypeLaunch, verifySyntheticAiOwnerArtifact, verifySyntheticAiLaunch, isSyntheticAiLaunchApproval, createSyntheticAiRuntimeFromCredentials, createPrototypeHostedListener, createSyntheticAiHostedListener, createRequestListener, createRuntime, createPrototypeRuntimeFromCredentials, createRuntimeDispatcher, createPrivacyDeletionRoute, createRailwayReplyHandlers, STAGE_ORIGIN, PROTOTYPE_RUNTIME_PROFILE };
