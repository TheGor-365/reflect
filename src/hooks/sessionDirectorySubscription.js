import { doc, onSnapshot } from 'firebase/firestore';
import { db, appId } from '../firebase/config';
import { readSessionDirectory } from '../api/sessionDirectoryService';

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
  let stopRevision = () => {};
  const rowStops = new Set();
  const open = () => {
    if (stopped || signal?.aborted) return false;
    try { assertCurrent(); return true; } catch { return false; }
  };
  const emit = (data, loading, error = null) => {
    if (open()) onState({ data, loading, error });
  };
  function detachRows() {
    for (const stop of rowStops) stop();
    rowStops.clear();
  }
  function invalidate() {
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
      const rows = new Map(), cached = new Set();
      const publish = () => {
        if (!current()) return;
        if (cached.size) emit([], false, ERROR);
        else if (rows.size !== ids.length) emit([], true);
        else emit(ids.map(id => rows.get(id)), false);
      };
      for (const id of ids) {
        if (!current()) break;
        const ref = doc(db, 'artifacts', appId, 'users', uid, 'sessions', id);
        const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, snapshot => {
          if (!current()) return;
          if (!fresh(snapshot)) {
            rows.delete(id);
            if (snapshot?.metadata?.fromCache !== false) cached.add(id);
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
        initialized = false;
        invalidate();
        emit([], snapshot?.metadata?.fromCache === false,
          snapshot?.metadata?.fromCache === false ? null : ERROR);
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
