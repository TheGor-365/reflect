// AD6.3b: isolated browser recovery state, not wired to Auth or HTTP.
// Local evidence is not server authority. Storage is not a cross-tab lock.
// Never persist credentials, tokens, raw response bodies or completion claims.
export const ACCOUNT_DELETION_RECOVERY_KEY = 'reflect:account-deletion-recovery:v1';
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const validUid = value => typeof value === 'string' && UID.test(value);
const plain = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const attention = () => new Error('account-deletion-recovery-attention');
const rowValid = row => exact(row, ['schemaVersion', 'uid', 'phase']) &&
  row.schemaVersion === 1 && validUid(row.uid) &&
  ['unconfirmed', 'accepted'].includes(row.phase);
const view = (status, sameOwner = false) => Object.freeze({
  status,
  suppressAutomaticGuest: status !== 'idle',
  canCheckStatus: sameOwner && status === 'unconfirmed',
  canExplicitRetry: sameOwner && status === 'unconfirmed'
});
// Same-realm notifications only, scoped to the exact Storage capability.
// Other tabs require storage events; neither notification is a lock.
const subscribersByStorage = new WeakMap();
export function createAccountDeletionRecovery({ storage } = {}) {
  const shareable = storage !== null && (typeof storage === 'object' || typeof storage === 'function');
  let subscribers = shareable ? subscribersByStorage.get(storage) : undefined;
  if (!subscribers) {
    subscribers = new Set();
    if (shareable) subscribersByStorage.set(storage, subscribers);
  }
  function subscribe(notify) {
    if (typeof notify !== 'function') throw attention();
    subscribers.add(notify);
    return () => subscribers.delete(notify);
  }
  function notifyChanged() {
    for (const notify of [...subscribers]) {
      if (!subscribers.has(notify)) continue;
      // One observer must not suppress other observers or alter the outcome
      // of the persisted intent. Observers always inspect durable state.
      try { notify(); } catch { /* notification is not settlement evidence */ }
    }
  }
  function read() {
    if (typeof storage?.getItem !== 'function' || typeof storage?.setItem !== 'function') throw attention();
    try {
      const raw = storage.getItem(ACCOUNT_DELETION_RECOVERY_KEY);
      if (raw === null) return null;
      if (typeof raw !== 'string' || raw.length > 512) throw attention();
      const row = JSON.parse(raw);
      if (!rowValid(row)) throw attention();
      return row;
    } catch { throw attention(); }
  }
  function write(row) {
    if (!rowValid(row)) throw attention();
    try {
      storage.setItem(ACCOUNT_DELETION_RECOVERY_KEY, JSON.stringify(row));
      const persisted = read();
      if (!persisted || persisted.uid !== row.uid || persisted.phase !== row.phase) throw attention();
    } catch { throw attention(); }
    finally { notifyChanged(); }
  }
  function inspect(currentUid = null) {
    try {
      const row = read();
      if (currentUid !== null && !validUid(currentUid)) return view('attention');
      if (!row) return view('idle');
      if (currentUid !== null && currentUid !== row.uid) return view('other-owner');
      return view(row.phase, currentUid === row.uid);
    } catch { return view('attention'); }
  }
  // Before dispatch, the caller must have explicit user confirmation and
  // a verified same-owner Auth session. No network call is made here.
  // Persistence failure prevents dispatch; an existing record never
  // authorizes an automatic retry or replacement by a different UID.
  function begin({ ownerUid, currentUid, confirmed } = {}) {
    if (confirmed !== true || !validUid(ownerUid) || currentUid !== ownerUid) throw attention();
    const row = read();
    if (row) {
      if (row.uid !== ownerUid) throw attention();
      return Object.freeze({ status: row.phase, mayDispatch: false });
    }
    write({ schemaVersion: 1, uid: ownerUid, phase: 'unconfirmed' });
    return Object.freeze({ status: 'unconfirmed', mayDispatch: true });
  }
  // Caller must correlate a real response to its authenticated request
  // captured for ownerUid. Never accept a caller-supplied arbitrary UID in
  // HTTP. A lost response, Auth failure or not-requested observation does
  // not establish that a concurrent intake did not commit.
  function observeResponse({ ownerUid, operation, httpStatus, body } = {}) {
    if (!validUid(ownerUid) || !['intake', 'status'].includes(operation)) throw attention();
    const row = read();
    if (!row || row.uid !== ownerUid) throw attention();
    const accepted = exact(body, ['status']) && body.status === 'accepted' &&
      ((operation === 'intake' && httpStatus === 202) || (operation === 'status' && httpStatus === 200));
    if (accepted && row.phase === 'unconfirmed') {
      write({ schemaVersion: 1, uid: ownerUid, phase: 'accepted' });
      return 'accepted';
    }
    return row.phase;
  }
  return Object.freeze({ inspect, begin, observeResponse, subscribe });
}
