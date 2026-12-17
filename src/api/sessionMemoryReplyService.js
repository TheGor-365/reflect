/**
 * M3d.3 — one explicit, potentially billable history-assisted turn.
 * Independent from the existing one-message transport. No automatic fallback
 * or retry. All excerpts are re-read by the trusted Railway server; the
 * browser submits only a one-use explicit intent: an ordinary same-session
 * send or the legacy separately approved digest. No client transcript.
 */
import { getLimitedUseToken } from 'firebase/app-check';
import { AI_CAPACITY_CODES } from './aiCapacityErrors';
import {
  auth, appCheckClient, hostedAiEnabled, stagingAppCheckEnabled
} from '../firebase/config';
import { sessionMemoryPreviewUiEnabled } from './sessionMemoryPreviewService';
import { railwayAiRecoveryEnabled } from './reflectRailwayService';
import { createRequestBody } from './reflectAssistantService';
import { isSupportedInteraction } from '../features/Sessions/interactionVersions';
import { contextLevelPolicy, normalizeContextCoverage } from './contextLevels';

const requested = import.meta.env.VITE_ENABLE_REFLECT_SESSION_MEMORY_REPLY === 'true';
const origin = (import.meta.env.VITE_REFLECT_RAILWAY_AI_ORIGIN || '').trim();
const safe = sessionMemoryPreviewUiEnabled && railwayAiRecoveryEnabled &&
  !hostedAiEnabled && stagingAppCheckEnabled &&
  import.meta.env.VITE_AI_STAGING_PROJECT_ID === 'reflect-ai-staging' &&
  origin === 'https://reflect-ai-api-staging.up.railway.app';
export const sessionMemoryReplyUiEnabled = requested && safe;
if (requested && !safe) {
  throw new Error('M3d paid history send requires approved signed staging preview and recovery.');
}

const RESOURCE = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST = /^[A-Za-z0-9_-]{12,80}$/;
const GRANT = /^[A-Za-z0-9_-]{16,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const SAFE_ERRORS = Object.freeze([
  'invalid-argument', 'invalid-session-history', 'unauthenticated',
  'reauthentication-required', 'permission-denied', 'not-found',
  'already-exists', 'resource-exhausted', 'context-capacity-exceeded', 'unavailable',
  'xai-invalid-request', 'xai-unauthorized', 'xai-forbidden',
  'xai-endpoint-not-found', 'xai-upstream-timeout', 'xai-request-too-large',
  'xai-rate-limited', 'xai-upstream-error', 'xai-unavailable',
  'invalid-provider-response', ...AI_CAPACITY_CODES
]);

export function buildSessionMemoryReplyPayload({
  sessionId, requestId, message, grantId, approvedDigest, confirmed, contextLevel,
  currentSessionContext, sourceTurnId: originalSourceTurnId, retryConfirmed
}) {
  const ordinary = currentSessionContext === true;
  const retry = retryConfirmed === true;
  if (retry ? (!ordinary || typeof originalSourceTurnId !== 'string' ||
      !/^user-[A-Za-z0-9_-]{12,80}$/.test(originalSourceTurnId) || originalSourceTurnId === 'user-' + requestId)
    : (retryConfirmed !== undefined || originalSourceTurnId !== undefined)) throw new Error('history-send-disabled');
  if (!sessionMemoryReplyUiEnabled ||
      (currentSessionContext !== undefined && !ordinary) ||
      (ordinary ? (grantId !== undefined || approvedDigest !== undefined ||
        confirmed !== undefined || typeof contextLevel !== "string") :
        (confirmed !== true || !GRANT.test(grantId || '') || !HASH.test(approvedDigest || ''))) ||
      !RESOURCE.test(sessionId || '') || !REQUEST.test(requestId || '') ||
      typeof message !== 'string' || !message.trim() ||
      message !== message.trim()) {
    throw new Error('history-send-disabled');
  }
  if (contextLevel !== undefined) contextLevelPolicy(contextLevel);
  // Existing producer owns exact one-message consent + durable turn IDs.
  // Its recovery mode MUST be enabled; never inject UID or client excerpts.
  const sourceTurnId = retry ? originalSourceTurnId : 'user-' + requestId;
  const base = createRequestBody(message, requestId, { sessionId, sourceTurnId, ...(retry ? {retryConfirmed:true} : {}) });
  if (base.sessionId !== sessionId || base.sourceTurnId !== sourceTurnId ||
      base.retryConfirmed !== (retry ? true : undefined)) throw new Error('history-send-disabled');
  if (ordinary) return Object.freeze({ ...base, currentSessionContext: true, contextLevel });
  return Object.freeze({
    ...base, grantId, approvedDigest, externalHistoryApproved: true,
    ...(contextLevel === undefined ? {} : { contextLevel })
  });
}

export async function sendSessionMemoryReply({ sessionId, requestId,
  message, grantId, approvedDigest, confirmed, contextLevel, currentSessionContext, sourceTurnId, retryConfirmed
}, {expectedOwner, assertCurrent = () => {}} = {}) {
  const payload = buildSessionMemoryReplyPayload({
    sessionId, requestId, message, grantId, approvedDigest, confirmed, contextLevel,
    currentSessionContext, sourceTurnId, retryConfirmed
  });
  if (!appCheckClient || !auth.currentUser) throw new Error('unauthenticated');
  const principal = auth.currentUser;
  const uid = expectedOwner === undefined ? principal.uid : expectedOwner;
  const check = () => {
    assertCurrent();
    if (!uid || principal.uid !== uid || auth.currentUser !== principal ||
        auth.currentUser?.uid !== uid) throw Error('unauthenticated');
  };
  check();
  let token, attestation;
  try {
    [token, attestation] = await Promise.all([
      principal.getIdToken(), getLimitedUseToken(appCheckClient)
    ]);
  } catch { throw new Error('unauthenticated'); }
  check();
  if (!token || !attestation?.token) throw new Error('unauthenticated');

  // Network outcome is ambiguous after dispatch. Never resubmit here, even
  // after an HTTP error, timeout, parse error or a page refresh.
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 44000);
  try {
    check();
    const response = await fetch(origin + '/v1/ai/session-memory-reply', {
      method: 'POST', mode: 'cors', cache: 'no-store', credentials: 'omit',
      headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
        'X-Firebase-AppCheck': attestation.token
      },
      body: JSON.stringify(payload), signal: abort.signal
    });
    const data = await response.json().catch(() => null);
    try { check(); }
    catch { throw new Error('history-result-unknown'); }
    if (response.status !== 200) {
      throw new Error(SAFE_ERRORS.includes(data?.error) ?
        data.error : 'history-result-unknown');
    }
    if (!data || data.model !== 'grok-4.3' ||
        data.persistedByServer !== true ||
        data.sourceTurnId !== payload.sourceTurnId ||
        (payload.retryConfirmed === true && data.requestId !== payload.requestId) ||
        data.historyUsed !== true ||
        !Number.isSafeInteger(data.excerptCount) ||
        data.excerptCount < 1 || data.excerptCount >
          (contextLevel === undefined ? 4 : contextLevelPolicy(contextLevel).maxTurns) ||
        typeof data.text !== 'string' ||
        !data.text.trim() || data.text.length > 2400) {
      throw new Error('history-result-unknown');
    }
    const coverage = normalizeContextCoverage(data.contextCoverage, data.excerptCount);
    if (currentSessionContext === true && !coverage) throw new Error('history-result-unknown');
    return Object.freeze({
      response: data.text.trim(), sourceTurnId: data.sourceTurnId,
      persistedByServer: true, historyUsed: true,
      ...(data.goalInstructorVersion==="reflect.goal-instructor.v1"?{goalInstructorVersion:data.goalInstructorVersion}:{}),
      excerptCount: data.excerptCount,
      ...(currentSessionContext === true ? {contextCoverage:coverage} : {}),
      interaction: isSupportedInteraction(data.interaction)
        ? data.interaction : null
    });
  } catch (error) {
    if (SAFE_ERRORS.includes(error?.message) ||
        error?.message === 'history-result-unknown') throw error;
    throw new Error('history-result-unknown');
  } finally { clearTimeout(timeout); }
}
