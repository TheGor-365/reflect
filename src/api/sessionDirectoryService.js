import { getLimitedUseToken } from 'firebase/app-check';
import { auth, appCheckClient, stagingAppCheckEnabled, hostedAiEnabled, appId } from '../firebase/config';

// Coordinated migration candidate. A public flag is not authorization;
// release guard must not activate it until client and Rules are aligned.
const ORIGIN = 'https://reflect-ai-api-staging.up.railway.app';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const validId = value => typeof value === 'string' && ID.test(value);
export const SESSION_DIRECTORY_MAX_PAGES = 32;
export const SESSION_DIRECTORY_PAGE_SIZE = 128;
export const sessionDirectoryRequested = () =>
  import.meta.env.VITE_ENABLE_REFLECT_SESSION_DIRECTORY === 'true';

function enabled() {
  return sessionDirectoryRequested() &&
    import.meta.env.VITE_REFLECT_RAILWAY_AI_ORIGIN === ORIGIN &&
    import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'true' &&
    stagingAppCheckEnabled && !hostedAiEnabled && appCheckClient &&
    appId === 'reflect-8fdc8' &&
    auth?.app?.options?.projectId === 'reflect-ai-staging' &&
    auth?.app?.options?.appId === '1:599679789981:web:d4d8743dbff0fe40af1d74';
}
const unavailable = () => new Error('session-directory-unavailable');

// Auth/App Check may need a separate network exchange before the directory
// request. Keep both phases bounded; do not spend the request budget while
// acquiring credentials. The SDK credential calls cannot be physically
// cancelled, so abort their caller and discard any late token instead.
const CREDENTIAL_TIMEOUT_MS = 45000;
const REQUEST_TIMEOUT_MS = 15000;
async function boundedPhase(signal, timeoutMs, operation) {
  if (signal?.aborted) throw unavailable();
  const controller = new AbortController();
  const abort = () => controller.abort();
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(unavailable());
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    if (signal?.aborted) abort();
    // Attach handlers even if the original SDK/transport settles after abort.
    // An obsolete generation cannot resume or send a directory request.
    return await Promise.race([cancelled, Promise.resolve().then(() => {
      if (controller.signal.aborted) throw unavailable();
      return operation(controller.signal);
    })]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

// Validate the entire page before exposing any ID. The server uses ASCII
// document IDs ordered by name; reject repeats, backwards cursors and
// unrecognized fields, rather than treating a truncated response as empty.
function checkedPage(body, after) {
  if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
      Object.keys(body).sort().join(',') !== 'ids,nextAfter' ||
      !Array.isArray(body.ids) || body.ids.length > SESSION_DIRECTORY_PAGE_SIZE) throw unavailable();
  let previous = after;
  for (const id of body.ids) {
    if (!validId(id) || (previous !== null && id <= previous)) throw unavailable();
    previous = id;
  }
  if (body.nextAfter !== null &&
      (!body.ids.length || body.nextAfter !== previous)) throw unavailable();
  return body;
}

/** Complete bounded ID discovery, with no Firestore collection fallback. */
export async function readSessionDirectory(ownerId, { assertCurrent = () => {}, signal } = {}) {
  if (!enabled() || !validId(ownerId) || typeof assertCurrent !== 'function') throw unavailable();
  const user = auth.currentUser;
  const current = () => {
    assertCurrent();
    if (!user || user.uid !== ownerId || auth.currentUser !== user || signal?.aborted) throw unavailable();
  };
  current();
  const ids = [];
  let after = null;
  for (let page = 0; page < SESSION_DIRECTORY_MAX_PAGES; page++) {
    current();
    try {
      const [idToken, attestation] = await boundedPhase(signal, CREDENTIAL_TIMEOUT_MS, () => {
        current();
        return Promise.all([user.getIdToken(), getLimitedUseToken(appCheckClient)]);
      });
      current();
      if (typeof idToken !== 'string' || !idToken ||
          typeof attestation?.token !== 'string' || !attestation.token) throw unavailable();
      const value = await boundedPhase(signal, REQUEST_TIMEOUT_MS, async requestSignal => {
        current();
        const response = await fetch(ORIGIN + '/v1/privacy/session-directory', {
          method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store',
          redirect: 'error', signal: requestSignal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken,
            'X-Firebase-AppCheck': attestation.token },
          body: JSON.stringify({ after })
        });
        if (requestSignal.aborted) throw unavailable();
        const body = await response.json();
        current();
        if (requestSignal.aborted || response.status !== 200) throw unavailable();
        return checkedPage(body, after);
      });
      current();
      ids.push(...value.ids);
      if (value.nextAfter === null) return ids;
      after = value.nextAfter;
    } catch {
      // Do not expose response text, token errors or partially read pages.
      throw unavailable();
    }
  }
  // A provisional bound, not evidence that all history fits. Never return
  // a partial directory as complete, or retry automatically after failure.
  throw unavailable();
}
