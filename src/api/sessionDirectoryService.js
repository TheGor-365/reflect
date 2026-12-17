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
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 15000);
    try {
      if (signal?.aborted) abort();
      const [idToken, attestation] = await Promise.all([
        user.getIdToken(), getLimitedUseToken(appCheckClient)
      ]);
      current();
      if (controller.signal.aborted || typeof idToken !== 'string' || !idToken ||
          typeof attestation?.token !== 'string' || !attestation.token) throw unavailable();
      const response = await fetch(ORIGIN + '/v1/privacy/session-directory', {
        method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store',
        redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken,
          'X-Firebase-AppCheck': attestation.token },
        body: JSON.stringify({ after })
      });
      const body = await response.json();
      current();
      if (controller.signal.aborted || response.status !== 200) throw unavailable();
      const value = checkedPage(body, after);
      ids.push(...value.ids);
      if (value.nextAfter === null) return ids;
      after = value.nextAfter;
    } catch {
      // Do not expose response text, token errors or partially read pages.
      throw unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  // A provisional bound, not evidence that all history fits. Never return
  // a partial directory as complete, or retry automatically after failure.
  throw unavailable();
}
