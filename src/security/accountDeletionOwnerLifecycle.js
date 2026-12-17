import { createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';
import { createDemoOwnerAdmission, createDemoRecoveryAuthAdmission } from './accountDeletionAdmission';
import { createOwnerDeletionScope } from './accountDeletionOwnerScope';
import { attachAccountRecoveryEvents } from './accountDeletionRecoveryEvents';

// Explicit demo-only lifecycle capability. The caller supplies actual Auth
// observations; this module never signs in, signs out, creates a guest or
// interprets recovery as server completion. Not a native SDK exclusion fence.
export function createDemoOwnerLifecycle({
  enabled = false, origin, auth, storage, locks, transport,
  windowTarget, documentTarget, waitMs = 15000,
  enableDeletionLane = false, reauthenticate, cleanupAcceptedDrafts = false
} = {}) {
  if (enabled === false) return null;
  const blocked = () => Error('account-admission-blocked');
  if (typeof enableDeletionLane !== 'boolean' || typeof cleanupAcceptedDrafts !== 'boolean' ||
      (enableDeletionLane && typeof reauthenticate !== 'function') ||
      (!enableDeletionLane && cleanupAcceptedDrafts) || !auth || !('currentUser' in auth) ||
      typeof storage?.getItem !== 'function' || typeof storage?.setItem !== 'function' ||
      ['start','retry','checkStatus'].some(key => typeof transport?.[key] !== 'function'))
    throw blocked();
  const recovery = createAccountDeletionRecovery({storage});
  const globalGate = createDemoRecoveryAuthAdmission({enabled,origin,recovery,locks,waitMs});
  const subscribers = new Set();
  let snapshot = Object.freeze({status:'pending'});
  let current, retained, target, pending, generation = 0, closed = false, disposed = false;
  let everBound = false;
  let lastRetainedPhase;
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
  const publish = (status, scope, changed = false) => {
    if (!changed && snapshot.status === status && snapshot.scope === scope) return;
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
      if (enableDeletionLane && current) {
        retained = current;
        lastRetainedPhase = recovery.inspect(retained.uid).status;
      }
      retire();
    }
    publish('attention');
  }
  function recheck() {
    if (disposed) return false;
    if (closed) {
      if (retained) {
        if (!same(retained.principal,retained.uid)) {
          retained = undefined;
          publish('attention',undefined,true);
        } else {
          const phase = recovery.inspect(retained.uid).status;
          if (phase !== 'idle') retained.allowIdle = false;
          if (phase !== lastRetainedPhase) {
            lastRetainedPhase = phase;
            publish('attention',undefined,true);
          }
        }
      }
      return false;
    }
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
  const laneAttention = () => Object.freeze({outcome:'attention',status:'unconfirmed'});
  function makeEntry(principal,uid) {
    const scope = createOwnerDeletionScope(uid);
    const entry = {principal,uid,scope,unsubscribe:()=>{},allowIdle:false};
    const active = () => !disposed && (current === entry || retained === entry) && same(principal,uid);
    entry.admission = createDemoOwnerAdmission({
      enabled,origin,ownerUid:uid,auth,storage,locks,scope,transport,waitMs,
      cleanupAcceptedDrafts,
      ...(enableDeletionLane ? {reauthenticate,deletionCurrent: operation =>
        active() && (operation !== 'start' || entry.allowIdle)} : {})
    });
    if (enableDeletionLane) {
      entry.lane = Object.freeze({
        async run(operation,input = {}) {
          recheck();
          if (!active() || input?.ownerUid !== uid ||
              typeof input.password !== 'string' ||
              (operation !== 'checkStatus' && input.confirmed !== true))
            return laneAttention();
          const phase = recovery.inspect(uid).status;
          if (phase !== 'idle') entry.allowIdle = false;
          if (operation === 'start') {
            if (phase !== 'idle' || (current !== entry && !entry.allowIdle)) return laneAttention();
            // Allow an explicit renewed start if reauth fails before intent.
            // Never reopen the ordinary workspace; once intent is observed,
            // a missing marker is not permission for a fresh start.
            entry.allowIdle = true;
          } else if (!['retry','checkStatus'].includes(operation) || phase !== 'unconfirmed') {
            return laneAttention();
          }
          const result = await entry.admission.runDeletion(operation,{
            ownerUid:uid,confirmed:input.confirmed,password:input.password
          });
          recheck();
          return active() ? result : laneAttention();
        }
      });
    }
    everBound = true;
    return entry;
  }
  function getDeletionLane(principal) {
    if (!enableDeletionLane || disposed) return undefined;
    const entry = current || retained;
    if (!entry || entry.principal !== principal || !same(principal,entry.uid)) return undefined;
    const phase = recovery.inspect(entry.uid).status;
    return phase === 'unconfirmed' || phase === 'accepted' ||
      (phase === 'idle' && (current === entry || entry.allowIdle)) ? entry.lane : undefined;
  }
  function observe(principal) {
    if (!recheck()) {
      // A fresh lifecycle can recover only an actual same-owner pending
      // principal. No ordinary scope is exposed; no automatic network call.
      if (enableDeletionLane && !disposed && !everBound && principal &&
          same(principal,principal.uid) && recovery.inspect(principal.uid).status === 'unconfirmed') {
        retained = makeEntry(principal,principal.uid);
        lastRetainedPhase = recovery.inspect(principal.uid).status;
        publish('attention',undefined,true);
      }
      return Promise.resolve(snapshot);
    }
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
        // A queued observation can become stale when an admitted Auth
        // operation changes currentUser before the SDK observer delivers it.
        // This barrier does not mutate identity or publish a scope. Do not
        // mistake a superseded observation for a failed admission lock;
        // the active/principal check immediately after acquisition still
        // denies all stale publication. A real gate/lock failure stays closed.
        await authAdmission.run(check => { check(); });
        if (!active() || !recheck()) return snapshot;
        if (principal === null) { publish('signed-out'); return snapshot; }
        const entry = makeEntry(principal,uid);
        const {scope,admission} = entry;
        if (!admission.recheck()) { quarantine(); return snapshot; }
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
    detach(); retire(); retained = undefined; publish('attention'); subscribers.clear();
    return retirement;
  }
  return Object.freeze({
    recovery,authAdmission,observe,recheck,dispose,getDeletionLane,
    getSnapshot:()=>snapshot,
    subscribe(notify) {
      if (typeof notify !== 'function' || disposed) throw blocked();
      subscribers.add(notify); return ()=>subscribers.delete(notify);
    }
  });
}
