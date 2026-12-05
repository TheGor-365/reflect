import { createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';
import { cleanupAcceptedOwnerDrafts } from './accountDeletionLocalDrafts';

// AD6.5c.2: isolated demo-only coordination. All cooperating writers and
// deletion transport calls must use this SAME lock name within one storage
// partition. AD6.5c.4 adds explicit demo-only local draft cleanup after
// correlated acceptance; no server authority or global cache erasure.
export const ACCOUNT_ADMISSION_LOCK = 'reflect:account-admission:v1';
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const blocked = () => Error('account-admission-blocked');
const attention = () => Object.freeze({ outcome: 'attention', status: 'unconfirmed' });

export function createDemoOwnerAdmission({
  enabled = false, origin, ownerUid, auth, storage, locks, scope, transport,
  waitMs = 15000, cleanupAcceptedDrafts = false, reauthenticate, deletionCurrent = () => true
} = {}) {
  if (enabled === false) return null;
  let url;
  try { url = new URL(origin); } catch { throw blocked(); }
  if (enabled !== true || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      !url.port || url.origin !== origin || typeof ownerUid !== 'string' || !UID.test(ownerUid) ||
      typeof locks?.request !== 'function' || typeof storage?.getItem !== 'function' ||
      typeof storage?.setItem !== 'function' ||
      typeof scope?.isOpen !== 'function' || typeof scope?.sealAndDrain !== 'function' ||
      typeof scope?.draftFence?.run !== 'function' ||
      typeof cleanupAcceptedDrafts !== 'boolean' || typeof deletionCurrent !== 'function' ||
      (reauthenticate !== undefined && typeof reauthenticate !== 'function') ||
      ['start', 'retry', 'checkStatus'].some(k => typeof transport?.[k] !== 'function') ||
      !Number.isSafeInteger(waitMs) || waitMs < 1 || waitMs > 15000) throw blocked();
  const owner = auth?.currentUser;
  if (!owner || owner.uid !== ownerUid) throw blocked();
  const same = () => auth?.currentUser === owner && owner.uid === ownerUid;
  const recovery = createAccountDeletionRecovery({ storage });
  let sealed = false;
  let drain;
  let deletionBusy = false;

  function seal() {
    if (sealed) return drain;
    sealed = true;
    // Existing scope owns listener detachment and its own admitted work.
    // Convert failure to attention; never reopen this mounted coordinator.
    try {
      drain = Promise.resolve(scope.sealAndDrain(ownerUid)).catch(() => ({ status: 'attention' }));
    } catch {
      drain = Promise.resolve({ status: 'attention' });
    }
    return drain;
  }

  function recheck() {
    if (!same() || recovery.inspect(ownerUid).status !== 'idle' ||
        !scope.isOpen(ownerUid)) seal();
    return !sealed;
  }

  function assertOpen(uid) {
    if (uid !== ownerUid || !recheck()) throw blocked();
  }

  // Abort only a QUEUED lock request. Never race an admitted operation with a
  // timer and release its lock before the actual promise settles.
  async function withLock(mode, operation) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), waitMs);
    try {
      return await locks.request(ACCOUNT_ADMISSION_LOCK, { mode, signal: controller.signal }, async lock => {
        clearTimeout(timer);
        if (controller.signal.aborted || lock?.name !== ACCOUNT_ADMISSION_LOCK || lock.mode !== mode)
          throw blocked();
        return await operation();
      });
    } finally { clearTimeout(timer); }
  }

  // Wrap the whole outer mutation, including transaction retries. Nested
  // helpers must use that admitted transaction, not reacquire browser locks.
  async function runWriter(uid, operation) {
    if (typeof operation !== 'function') throw blocked();
    assertOpen(uid);
    return withLock('shared', async () => {
      // A queued writer must recheck durable recovery AFTER obtaining lock.
      assertOpen(uid);
      return scope.draftFence.run(uid, operation);
    });
  }

  async function drainedScope() {
    let timer;
    try {
      const result = await Promise.race([
        seal(),
        new Promise(resolve => { timer = setTimeout(() => resolve({ status: 'attention' }), waitMs); })
      ]);
      return result?.status === 'draft-drained-listeners-detached';
    } finally { clearTimeout(timer); }
  }

  function permitted(operation) {
    if (!same() || deletionCurrent(operation) !== true) return false;
    const state = recovery.inspect(ownerUid);
    return operation === 'start' ? state.status === 'idle' :
      operation === 'retry' ? state.canExplicitRetry === true :
      operation === 'checkStatus' && state.canCheckStatus === true;
  }

  async function runDeletion(operation, input = {}) {
    if (!['start','retry','checkStatus'].includes(operation) ||
        input?.ownerUid !== ownerUid || (operation !== 'checkStatus' && input.confirmed !== true) ||
        deletionBusy || !permitted(operation) ||
        (reauthenticate !== undefined && typeof input.password !== 'string')) return attention();
    deletionBusy = true;
    // Synchronously close this workspace before queuing exclusive access.
    // Existing admitted writers keep their shared locks until settlement.
    seal();
    try {
      return await withLock('exclusive', async () => {
        if (!permitted(operation) || !await drainedScope() || !permitted(operation)) return attention();
        // Explicit retained lane reauth runs inside the SAME exclusive lock.
        // Do not invoke the ordinary global Auth gate, which is now closed.
        if (reauthenticate !== undefined) {
          if (await reauthenticate({auth,owner,ownerUid,password:input.password,confirmed:true}) !== true ||
              !permitted(operation)) return attention();
        }
        // Existing transport persists intent, correlates original Auth object
        // and updates recovery. No second state machine or automatic retry.
        const result = await transport[operation]({ ownerUid, ...(operation === 'checkStatus' ? {} : { confirmed: true }) });
        if (!same() || deletionCurrent() !== true) return attention();
        const phase = recovery.inspect(ownerUid).status;
        if (phase === 'attention' || phase === 'other-owner') return attention();
        if (result?.outcome === 'accepted' &&
            (result.status !== 'accepted' || phase !== 'accepted')) return attention();
        if (phase === 'accepted' && result?.outcome !== 'accepted') return attention();
        // Only a correlated accepted result from the trusted injected transport
        // in this exclusive admission can authorize local cleanup. A persisted
        // marker alone, timeout, rejection or a forged storage event cannot.
        if (cleanupAcceptedDrafts && result?.outcome === 'accepted') {
          const cleanup = cleanupAcceptedOwnerDrafts({storage,ownerUid,currentUid:owner.uid,
            writersQuiesced:true,isCurrent:()=>same() && deletionCurrent() === true});
          if (!same() || deletionCurrent() !== true || recovery.inspect(ownerUid).status !== 'accepted') return attention();
          // Acceptance and local cleanup are separate evidence. Never claim
          // server completion, global cache erasure or automatic retry.
          return Object.freeze({...result,localCleanup:cleanup.status});
        }
        return result;
      });
    } catch { return attention(); }
    finally { deletionBusy = false; }
  }

  // Initial observation quarantines a new instance when recovery is pending.
  // A future browser event adapter must call recheck on storage/focus changes.
  recheck();
  // Bound facade for explicit OwnerDeletionBoundary injection. Keep the raw
  // local draft fence inside the admitted operation: reacquiring a browser
  // shared lock from a nested helper can deadlock behind a queued exclusive.
  const workspaceScope = Object.freeze({
    ...scope, runWriter, recheckAdmission: recheck
  });
  return Object.freeze({ assertOpen, recheck, runWriter, runDeletion, workspaceScope });
}

// Explicit demo-only Auth admission for operations which can start without a
// UID. Reuse the deletion coordinator's lock, exclusively: do not nest this
// inside an admitted owner writer. The storage partition and cooperative SDK
// boundary are the limit of this contract, not provider-level exclusion.
export function createDemoRecoveryAuthAdmission({
  enabled = false, origin, recovery, locks, waitMs = 15000
} = {}) {
  if (enabled === false) return null;
  let url;
  try { url = new URL(origin); } catch { throw blocked(); }
  if (enabled !== true || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      !url.port || url.origin !== origin || typeof recovery?.inspect !== 'function' ||
      typeof locks?.request !== 'function' || !Number.isSafeInteger(waitMs) ||
      waitMs < 1 || waitMs > 15000) throw blocked();
  let sealed = false;
  function recheck() {
    if (!sealed) {
      try {
        const state = recovery.inspect(null);
        sealed = state?.status !== 'idle' || state?.suppressAutomaticGuest !== false;
      } catch { sealed = true; }
    }
    return !sealed;
  }
  function assertOpen() { if (!recheck()) throw blocked(); }
  async function run(operation) {
    if (typeof operation !== 'function') throw blocked();
    assertOpen();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), waitMs);
    try {
      return await locks.request(ACCOUNT_ADMISSION_LOCK, { mode:'exclusive', signal:controller.signal }, async lock => {
        clearTimeout(timer);
        if (controller.signal.aborted || lock?.name !== ACCOUNT_ADMISSION_LOCK || lock.mode !== 'exclusive') throw blocked();
        assertOpen();
        const result = await operation(assertOpen);
        assertOpen();
        return result;
      });
    } finally { clearTimeout(timer); }
  }
  recheck();
  return Object.freeze({ run, recheck });
}
