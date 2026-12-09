/**
 * Stage04H — separate Railway transport for the existing Sessions flow.
 * Only one consented message crosses the wire; no history, profile or diary.
 * The browser NEVER sees the xAI key or Firebase Admin credential.
 */
import { getLimitedUseToken } from "firebase/app-check";
import { AI_CAPACITY_CODES } from "./aiCapacityErrors";
import { auth, appCheckClient, stagingAppCheckEnabled, hostedAiEnabled } from "../firebase/config";

const requested = import.meta.env.VITE_ENABLE_REFLECT_RAILWAY_AI === "true";
const precheckRequested = import.meta.env.VITE_ENABLE_REFLECT_RAILWAY_PRECHECK === "true";
const origin = (import.meta.env.VITE_REFLECT_RAILWAY_AI_ORIGIN || "").trim();
// Exact domain: do not accept unrelated *.up.railway.app staging targets.
const safeOrigin = origin === "https://reflect-ai-api-staging.up.railway.app";
const safeClient = safeOrigin && stagingAppCheckEnabled && !hostedAiEnabled;
export const railwayAiEnabled = requested && safeClient;
const recoveryRequested = import.meta.env.VITE_ENABLE_REFLECT_AI_RECOVERY === "true";
// A separate staging frontend switch. The server has its own independent OFF
// by default receipt gate. Neither permits reading consented chat history.
export const railwayAiRecoveryEnabled = recoveryRequested && railwayAiEnabled;
export const railwayPrecheckEnabled = precheckRequested && safeClient && !requested;

if ((recoveryRequested && !railwayAiRecoveryEnabled) ||
    (requested && !railwayAiEnabled) ||
    (precheckRequested && !railwayPrecheckEnabled)) {
  throw new Error("Railway AI requires the isolated signed staging configuration.");
}

export async function getRailwayAnalysis(payload, {expectedOwner, assertCurrent = () => {}} = {}) {
  if (!railwayAiEnabled || !appCheckClient || !auth.currentUser) {
    throw new Error("ai-disabled");
  }
  const principal = auth.currentUser;
  const uid = expectedOwner === undefined ? principal.uid : expectedOwner;
  const check = () => {
    assertCurrent();
    if (!uid || principal.uid !== uid || auth.currentUser !== principal ||
        auth.currentUser?.uid !== uid) throw Error("unauthenticated");
  };
  check();
  const [idToken, appCheck] = await Promise.all([
    principal.getIdToken(),
    getLimitedUseToken(appCheckClient)
  ]);
  check();
  if (!idToken || !appCheck?.token) throw new Error("attestation-unavailable");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 44000);
  try {
    // R8 uses a server-atomic route. Legacy R7 /reply remains unchanged.
    const path = railwayAiRecoveryEnabled
      ? "/v1/ai/reply-recovery" : "/v1/ai/reply";
    check();
    const response = await fetch(origin + path, {
      method: "POST",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
        "X-Firebase-AppCheck": appCheck.token
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    // Never surface raw upstream bodies or tokens in UI/debug output.
    if (response.status !== 200) {
      // Auth failures happen BEFORE the provider is invoked. Only accept
      // whitelisted server error codes; no raw upstream bodies or tokens.
      const error = await response.json().catch(() => null);
      check();
      const safeCodes = [
        "reauthentication-required", "unauthenticated",
        "auth-permission-missing", "auth-verification-unavailable",
        "attestation-unavailable", "permission-denied",
        "xai-invalid-request", "xai-unauthorized", "xai-forbidden",
        "xai-endpoint-not-found", "xai-upstream-timeout",
        "xai-request-too-large", "xai-rate-limited",
        "xai-upstream-error", "xai-unavailable",
        "invalid-provider-response", "resource-exhausted", "context-capacity-exceeded",
        ...AI_CAPACITY_CODES
      ];
      throw new Error(safeCodes.includes(error?.error)
        ? error.error : "ai-request-not-completed");
    }
    const data = await response.json();
    check();
    if (!data || typeof data.text !== "string" ||
        !data.text.trim() || data.text.length > 2400 ||
        data.model !== "grok-4.3") {
      throw new Error("invalid-server-response");
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stage04H nonbillable signed browser QA. No text, profile, history, diary
 * or provider instructions are transmitted. The server verifies genuine
 * Firebase Auth and *consumes* a limited-use App Check token before its
 * independent REFLECT_XAI_OUTBOUND_ENABLED=no gate returns 503.
 *
 * Never treat a generic 503 or 401 as success: only provider-disabled
 * from the exact isolated Railway origin proves that token gates passed.
 */
export async function checkRailwayAttestation() {
  if (!railwayPrecheckEnabled || !appCheckClient || !auth.currentUser) {
    throw new Error("attestation-unavailable");
  }
  const [idToken, appCheck] = await Promise.all([
    auth.currentUser.getIdToken(),
    getLimitedUseToken(appCheckClient)
  ]);
  if (!idToken || !appCheck?.token) throw new Error("attestation-unavailable");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(origin + "/v1/ai/reply", {
      method: "POST",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
        "X-Firebase-AppCheck": appCheck.token
      },
      // Strictly empty diagnostic body. No user text and no paid request.
      body: "{}",
      signal: controller.signal
    });
    if (response.status !== 503) throw new Error("attestation-failed");
    const result = await response.json();
    if (result?.error !== "provider-disabled") {
      throw new Error("attestation-failed");
    }
    return true;
  } catch {
    throw new Error("attestation-failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Non-billable staging probe for the existing registered account.
 * Submits EXACTLY {}, after signed Auth + consumable App Check.
 * Does not call Grok, reserve money, send diary text or retry automatically.
 */
export async function checkRailwayReadiness() {
  if (!railwayAiEnabled || !appCheckClient || !auth.currentUser) {
    throw new Error("attestation-unavailable");
  }
  const [idToken, appCheck] = await Promise.all([
    auth.currentUser.getIdToken(),
    getLimitedUseToken(appCheckClient)
  ]);
  if (!idToken || !appCheck?.token) throw new Error("attestation-unavailable");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(origin + "/v1/ai/diagnostics", {
      method: "POST",
      mode: "cors", cache: "no-store", credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
        "X-Firebase-AppCheck": appCheck.token
      },
      body: "{}", signal: controller.signal
    });
    const result = await response.json().catch(() => null);
    if (response.status !== 200) {
      const safeCodes = [
        "reauthentication-required", "unauthenticated",
        "auth-permission-missing", "auth-verification-unavailable",
        "attestation-unavailable", "permission-denied", "invalid-argument"
      ];
      throw new Error(safeCodes.includes(result?.error)
        ? result.error : "diagnostics-unavailable");
    }
    if (result?.model !== "grok-4.3" ||
        !["ready", "outbound-disabled", "runtime-disabled"].includes(result?.status)) {
      throw new Error("diagnostics-unavailable");
    }
    return result.status;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read-only xAI catalog probe. The user clicks explicitly; the server checks
 * Firebase Auth, App Check, private entitlement and the private runtime flag.
 * Requests GET /v1/models/grok-4.3, NEVER POST /v1/responses.
 * No prompt, diary, profile, payment details, or credentials sent to the UI.
 */
export async function checkRailwayProviderAccess() {
  if (!railwayAiEnabled || !appCheckClient || !auth.currentUser) {
    throw new Error("attestation-unavailable");
  }
  const [idToken, appCheck] = await Promise.all([
    auth.currentUser.getIdToken(),
    getLimitedUseToken(appCheckClient)
  ]);
  if (!idToken || !appCheck?.token) throw new Error("attestation-unavailable");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(origin + "/v1/ai/provider-diagnostics", {
      method: "POST", mode: "cors", cache: "no-store", credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
        "X-Firebase-AppCheck": appCheck.token
      },
      body: "{}", signal: controller.signal
    });
    const result = await response.json().catch(() => null);
    if (response.status !== 200) {
      const safeCodes = [
        "reauthentication-required", "unauthenticated",
        "auth-permission-missing", "auth-verification-unavailable",
        "attestation-unavailable", "permission-denied", "invalid-argument"
      ];
      throw new Error(safeCodes.includes(result?.error)
        ? result.error : "diagnostics-unavailable");
    }
    const allowedStatuses = [
      "model-accessible", "credentials-unavailable",
      "credentials-rejected", "access-denied", "model-unavailable",
      "provider-rate-limited", "provider-unavailable", "runtime-disabled"
    ];
    if (result?.model !== "grok-4.3" ||
        !allowedStatuses.includes(result?.status)) {
      throw new Error("diagnostics-unavailable");
    }
    return result.status;
  } finally {
    clearTimeout(timer);
  }
}


/**
 * Owner-requested FREE recovery status, NEVER a provider operation. A new
 * signed limited-use App Check token is consumed each time; zero transcript
 * or profile is transmitted. No automatic retry and no sensitive logs.
 */
export async function readRailwayTurnStatus(sessionId, sourceTurnId, {expectedOwner, assertCurrent = () => {}} = {}) {
  if (!railwayAiRecoveryEnabled || !appCheckClient || !auth.currentUser ||
      typeof sessionId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) ||
      typeof sourceTurnId !== "string" ||
      !/^user-[A-Za-z0-9_-]{12,80}$/.test(sourceTurnId)) {
    throw new Error("invalid-argument");
  }
  const principal = auth.currentUser;
  const uid = expectedOwner === undefined ? principal.uid : expectedOwner;
  const check = () => {
    assertCurrent();
    if (!uid || principal.uid !== uid || auth.currentUser !== principal ||
        auth.currentUser?.uid !== uid) throw Error("unauthenticated");
  };
  check();
  const [idToken, appCheck] = await Promise.all([
    principal.getIdToken(), getLimitedUseToken(appCheckClient)
  ]);
  check();
  if (!idToken || !appCheck?.token) throw new Error("attestation-unavailable");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15000);
  try {
    check();
    const response = await fetch(origin + "/v1/ai/attempt-status", {
      method: "POST", mode: "cors", cache: "no-store",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
        "X-Firebase-AppCheck": appCheck.token
      },
      body: JSON.stringify({ sessionId, sourceTurnId }),
      signal: abort.signal
    });
    const data = await response.json().catch(() => null);
    check();
    if (response.status !== 200) {
      const allow = [
        "unauthenticated", "reauthentication-required", "permission-denied",
        "attestation-unavailable", "not-found", "invalid-argument",
        "auth-verification-unavailable", "auth-permission-missing"
      ];
      throw new Error(allow.includes(data?.error) ? data.error : "recovery-unavailable");
    }
    const states = [
      "not_tracked", "reply_exists", "provider_pending",
      "outcome_unknown", "failed_before_provider",
      "failed_after_provider", "persisted_reply"
    ];
    if (!states.includes(data?.status) || data.sessionId !== sessionId ||
        data.sourceTurnId !== sourceTurnId ||
        typeof data.billedPossible !== "boolean" ||
        typeof data.canRetry !== "boolean") {
      throw new Error("invalid-server-response");
    }
    return {
      status: data.status, billedPossible: data.billedPossible,
      canRetry: data.canRetry && ["not-dispatched","settled"].includes(data.settlement),
      settlement: ["not-dispatched","settled"].includes(data.settlement) ? data.settlement : "unknown",
      errorCode: data.errorCode || null,
      requestId: data.requestId || null
    };
  } finally {
    clearTimeout(timer);
  }
}
