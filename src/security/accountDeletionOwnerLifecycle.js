import { createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';
import { createDemoOwnerAdmission, createDemoRecoveryAuthAdmission } from './accountDeletionAdmission';
import { createOwnerDeletionScope } from './accountDeletionOwnerScope';
import { attachAccountRecoveryEvents } from './accountDeletionRecoveryEvents';

// Explicit demo-only lifecycle capability. The caller supplies actual Auth
// observations; this module never signs in, signs out, creates a guest or
// interprets recovery as server completion. Not a native SDK exclusion fence.
export function createDemoOwnerLifecycle({
  enabled = false, origin, auth, storage, locks, transport,
  windowTarget, documentTarget, waitMs = 15000
} = {}) {
  if (enabled === false) return null;
  const blocked = () => Error('account-admission-blocked');
  if (!auth || !('currentUser' in auth) ||
      typeof storage?.getItem !== 'function' || typeof storage?.setItem !== 'function' ||
      ['start','retry','checkStatus'].some(key => typeof transport?.[key] !== 'function'))
    throw blocked();
  const recovery = createAccountDeletionRecovery({storage});
  const globalGate = createDemoRecoveryAuthAdmission({enabled,origin,recovery,locks,waitMs});
  const subscribers = new Set();
  let snapshot = Object.freeze({status:'pending'});
  let current, target, pending, generation = 0, closed = false, disposed = false;
  let retirement = Promise.resolve(true);
  // The exposed global gate belongs to this lifecycle, not to a retired
  // workspace. Disposal/quarantine denies new work and suppresses settlement
  // publication, while the underlying lock remains held until actual settlement.
  const authAdmission = Object.freeze({
    recheck: () => !disposed && !closed && globalGate.recheck(),
    async run(operation) {
      if (typeof operation !== 'function' || !authAdmission.recheck()) throw blocked();
      return globalGate.run(async check => {
        const assertCurrent = () => {
          if (disposed || closed) throw blocked();
          check();
        };
        assertCurrent();
        const result = await operation(assertCurrent);
        assertCurrent();
        return result;
      });
    }
  });
  const publish = (status, scope) => {
    if (snapshot.status === status && snapshot.scope === scope) return;
    snapshot = Object.freeze({status,...(scope ? {scope} : {})});
    for (const notify of [...subscribers]) {
      if (subscribers.has(notify)) {
        try { notify(); } catch { /* notification is not admission */ }
      }
    }
  };
  function retire() {
    const old = current;
    current = undefined;
    if (!old) return;
    old.unsubscribe();
    let drain;
    try { drain = Promise.resolve(old.scope.sealAndDrain(old.uid)); }
    catch { drain = Promise.resolve({status:'attention'}); }
    retirement = Promise.all([retirement,drain.catch(()=>({status:'attention'}))])
      .then(([prior,result])=>prior && result?.status === 'draft-drained-listeners-detached');
  }
  function quarantine() {
    if (!closed) {
      closed = true;
      generation++;
      target = undefined;
      retire();
    }
    publish('attention');
  }
  function recheck() {
    if (disposed || closed) return false;
    if (!authAdmission.recheck()) { quarantine(); return false; }
    if (current) {
      if (!current.scope.isOpen(current.uid)) { quarantine(); return false; }
      if (auth.currentUser !== current.principal || current.principal.uid !== current.uid) {
        generation++;
        target = undefined;
        retire();
        publish('pending');
      } else if (!current.admission.recheck()) {
        quarantine();
        return false;
      }
    }
    return !closed;
  }
  const same = (principal, uid) => auth.currentUser === principal &&
    (principal === null || principal?.uid === uid);
  function observe(principal) {
    if (!recheck()) return Promise.resolve(snapshot);
    const uid = principal?.uid;
    // Ignore stale callbacks rather than treating them as signed-out evidence.
    if (!same(principal,uid)) return Promise.resolve(snapshot);
    if (principal !== null && (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))) {
      quarantine(); return Promise.resolve(snapshot);
    }
    if (current?.principal === principal && current?.uid === uid) return Promise.resolve(snapshot);
    if (target?.principal === principal && target?.uid === uid && pending) return pending;
    const id = ++generation;
    target = {principal,uid};
    retire();
    publish('pending');
    const active = () => !disposed && !closed && generation === id && same(principal,uid);
    const operation = (async()=>{
      try {
        if (!await retirement) { quarantine(); return snapshot; }
        if (!active() || !recheck()) return snapshot;
        // Wait behind all earlier cooperating writer/Auth/deletion locks.
        // No owner lock is acquired from inside this barrier.
        await authAdmission.run(check => { check(); if (!active()) throw blocked(); });
        if (!active() || !recheck()) return snapshot;
        if (principal === null) { publish('signed-out'); return snapshot; }
        const scope = createOwnerDeletionScope(uid);
        const admission = createDemoOwnerAdmission({
          enabled,origin,ownerUid:uid,auth,storage,locks,scope,transport,waitMs
        });
        if (!admission.recheck()) { quarantine(); return snapshot; }
        const entry = {principal,uid,scope,admission,unsubscribe:()=>{}};
        current = entry;
        entry.unsubscribe = scope.subscribe(() => {
          if (current === entry && scope.getSnapshot()) quarantine();
        });
        publish('ready',admission.workspaceScope);
        return snapshot;
      } catch {
        if (generation === id && !disposed) quarantine();
        return snapshot;
      }
    })();
    pending = operation;
    void operation.then(() => { if (pending === operation) { pending = undefined; target = undefined; } });
    return operation;
  }
  const detach = attachAccountRecoveryEvents({recovery,recheck,windowTarget,documentTarget});
  function dispose() {
    if (disposed) return retirement;
    disposed = true; generation++; target = undefined;
    detach(); retire(); publish('attention'); subscribers.clear();
    return retirement;
  }
  return Object.freeze({
    recovery,authAdmission,observe,recheck,dispose,
    getSnapshot:()=>snapshot,
    subscribe(notify) {
      if (typeof notify !== 'function' || disposed) throw blocked();
      subscribers.add(notify); return ()=>subscribers.delete(notify);
    }
  });
}
