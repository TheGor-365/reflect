import { getLimitedUseToken } from 'firebase/app-check';
import { auth, appCheckClient, stagingAppCheckEnabled, hostedAiEnabled, appId } from '../firebase/config';

const requested = import.meta.env.VITE_ENABLE_REFLECT_SESSION_DELETION === 'true';
const origin = 'https://reflect-ai-api-staging.up.railway.app';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const secureSessionDeletionRequested = requested;
export const secureSessionDeletionEnabled = requested &&
  import.meta.env.VITE_REFLECT_RAILWAY_AI_ORIGIN === origin &&
  stagingAppCheckEnabled && !hostedAiEnabled && appId === 'reflect-8fdc8' &&
  auth?.app?.options?.projectId === 'reflect-ai-staging' &&
  auth?.app?.options?.appId === '1:599679789981:web:d4d8743dbff0fe40af1d74' &&
  import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'true';

// Only exact status/body pairs from the pinned route are definitive refusals.
// A 503 can occur after commit; unknown responses are never proof of non-deletion.
const refusals = new Map([
  [400, 'invalid-argument'], [401, 'unauthenticated'],
  [403, 'permission-denied'], [404, 'session-not-found'],
  [409, 'archived-session'], [429, 'resource-exhausted']
]);
function deletionError(outcome, code = 'session-deletion-unavailable') {
  return Object.assign(new Error('session-deletion-unavailable'), { outcome, code });
}

export async function deleteSessionSecurely(ownerId, sessionId, assertCurrent = () => {}) {
  if (!secureSessionDeletionEnabled || !appCheckClient)
    throw deletionError('¶»§q«^