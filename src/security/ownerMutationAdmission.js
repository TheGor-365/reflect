// Explicit owner workspace admission only; undefined preserves existing runtime.
// Never treat a returned promise as proof of remote SDK/offline queue drainage.
export function ownerMutationOpen(scope, uid) {
  if (!uid) return false;
  if (scope === undefined) return true;
  return scope?.isOpen?.(uid) === true &&
    (scope.recheckAdmission === undefined ||
      (typeof scope.recheckAdmission === 'function' && scope.recheckAdmission() === true));
}

export function runOwnerMutation(scope, uid, operation) {
  const guarded = () => {
    if (!ownerMutationOpen(scope, uid)) throw Error('account-admission-blocked');
    return operation();
  };
  if (scope === undefined) return guarded();
  if (!ownerMutationOpen(scope, uid)) throw Error('account-admission-blocked');
  if (scope.runWriter !== undefined) {
    if (typeof scope.runWriter !== 'function') throw Error('account-admission-blocked');
    return scope.runWriter(uid, guarded);
  }
  // Existing injected local-only scopes remain compatible, but only track
  // their own returned promises. Do not reacquire a browser lock inside one.
  if (typeof scope.draftFence?.run !== 'function') throw Error('account-admission-blocked');
  return scope.draftFence.run(uid, guarded);
}
