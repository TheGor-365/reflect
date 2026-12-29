import { doc, onSnapshot } from 'firebase/firestore';
import { db, appId } from '../firebase/config';
import { readSessionDirectory } from '../api/sessionDirectoryService';

const SERVER_CONFIRMATION_MS = 30000;
const ERROR = 'Не удалось загрузить данные. Проверьте соединение и права доступа.';
const fresh = snapshot => snapshot?.metadata?.fromCache === false &&
  snapshot?.metadata?.hasPendingWrites === false;

// Candidate only: one owner revision listener, one signed directory read
// at a time, and individual document listeners. No collection fallback.
// Rules must enforce atomic create/revision and tombstone-protected get
// before this flag can be enabled in a release.
export function subscribeSessionDirectory(uid, { signal, assertCurrent, onState }) {
  let stopped = false, epoch = 0, revision = null, initialized = false;
  let lastVersion = 0, running = false, wanted = null, controller;
  let readyOnce = false, seenServerRevision = false, confirmationTimer;
  let stopRevision = () => {};
  const rowStops = new Set();
  const open = () => {
    if (stopped || signal?.aborted) return false;
    try { assertCurrent(); return true; } catch { return false; }
  };
  const emit = (data, loading, error = null) => {
    if (!open()) return;
    // Cached or incomplete records never reach the workspace. Distinguish a
    // bounded same-owner revalidation from initial load or a terminal error.
    if (error) readyOnce = false;
    const directoryRefreshing = loading && readyOnce;
    if (!loading && !error) readyOnce = true;
    onState({ data, loading, error, ...(directoryRefreshing ? { directoryRefreshing: true } : {}) });
  };
  function detachRows() {
    for (const stop of rowStops) stop();
    rowStops.clear();
  }
  function clearConfirmation() {
    clearTimeout(confirmationTimer);
    confirmationTimer = undefined;
  }
  function awaitConfirmation(expected) {
    if (confirmationTimer !== undefined) return;
    confirmationTimer = setTimeout(() => {
      confirmationTimer = undefined;
      if (!open() || epoch !== expected) return;
      // Keep the revision listener alive for a subsequent authoritative
      // revision; do not retry the signed directory or reveal cached data.
      failRows(expected);
    }, SERVER_CONFIRMATION_MS);
  }
  function invalidate() {
    clearConfirmation();
    ++epoch;
    wanted = null;
    controller?.abort();
    detachRows();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    invalidate();
    stopRevision();
    signal?.removeEventListener('abort', stop);
  }
  function failRows(expected) {
    if (!open() || epoch !== expected) return;
    invalidate();
    emit([], false, ERROR);
  }
  async function drain() {
    if (running || wanted === null || !open()) return;
    running = true;
    const expected = wanted;
    wanted = null;
    controller = new AbortController();
    const request = controller;
    const current = () => open() && epoch === expected && !request.signal.aborted;
    try {
      const ids = await readSessionDirectory(uid, {
        signal: request.signal,
        assertCurrent: () => { if (!current()) throw Error('directory-generation-changed'); }
      });
      if (!current()) return;
      if (!ids.length) { emit([], false); return; }
      const rows = new Map(), cached = new Set(), confirmed = new Set();
      const publish = () => {
        if (!current()) return;
        if (cached.size) {
          clearConfirmation();
          emit([], false, ERROR);
        } else if (rows.size !== ids.length) {
          awaitConfirmation(expected);
          emit([], true);
        } else {
          clearConfirmation();
          emit(ids.map(id => rows.get(id)), false);
        }
      };
      // The SDK may emit cache-first snapshots even while online. Wait for
      // every server-confirmed row, never publish a partial or cached list.
      awaitConfirmation(expected);
      for (const id of ids) {
        if (!current()) break;
        const ref = doc(db, 'artifacts', appId, 'users', uid, 'sessions', id);
        const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, snapshot => {
          if (!current()) return;
          if (!fresh(snapshot)) {
            rows.delete(id);
            if (snapshot?.metadata?.fromCache !== false && confirmed.has(id) &&
                snapshot?.metadata?.hasPendingWrites !== true) cached.add(id);
            else cached.delete(id);
            publish();
            return;
          }
          cached.delete(id);
          if (snapshot.id !== id || snapshot.exists() !== true) {
            failRows(expected);
            return;
          }
          const fields = snapshot.data();
          if (!fields || (fields.uid != null && fields.uid !== uid) ||
              (fields.ownerUid != null && fields.ownerUid !== uid)) {
            failRows(expected);
            return;
          }
          confirmed.add(id);
          rows.set(id, { ...fields, id });
          publish();
        }, () => failRows(expected));
        if (current()) rowStops.add(unsubscribe);
        else unsubscribe();
      }
    } catch {
      failRows(expected);
    } finally {
      if (controller === request) controller = undefined;
      running = false;
      if (wanted !== null && open()) void drain();
    }
  }
  if (!open()) return stop;
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const ref = doc(db, 'artifacts', appId, 'users', uid, 'sessionDirectoryControl', 'revision');
    const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, snapshot => {
      if (!open()) return;
      if (!fresh(snapshot)) {
        // An ordinary local batch emits pending metadata (sometimes also
        // cache-origin); it is not an acknowledged revision. Never trust it.
        // Likewise an initial cache-first revision is not an offline verdict.
        const waiting = snapshot?.metadata?.hasPendingWrites === true ||
          snapshot?.metadata?.fromCache === false || !seenServerRevision;
        if (initialized || wanted !== null) invalidate();
        initialized = false;
        if (waiting) {
          awaitConfirmation(epoch);
          emit([], true);
        } else {
          invalidate();
          emit([], false, ERROR);
        }
        return;
      }
      const value = snapshot.exists() ? snapshot.data() : null;
      const next = value === null ? 0 : value?.version;
      if ((value !== null && (Object.keys(value).join(',') !== 'version' ||
           !Number.isSafeInteger(next) || next < 1)) || next < lastVersion) {
        initialized = false;
        invalidate();
        emit([], false, ERROR);
        return;
      }
      if (initialized && revision === next) return;
      initialized = true;
      seenServerRevision = true;
      revision = next;
      lastVersion = next;
      invalidate();
      emit([], true);
      wanted = epoch;
      void drain();
    }, () => {
      if (!open()) return;
      invalidate();
      emit([], false, ERROR);
      stop();
    });
    if (stopped) unsubscribe();
    else stopRevision = unsubscribe;
  } catch {
    emit([], false, ERROR);
    stop();
  }
  return stop;
}
