import { ACCOUNT_DELETION_RECOVERY_KEY } from './accountDeletionRecovery.mjs';

// AD6.5c.3: event delivery only. Consumers re-read durable state and latch
// their existing admission/scope; never trust the event's newValue, UID or
// phase, and never interpret focus/storage as permission to reopen.
export function attachAccountRecoveryEvents({
  recovery, recheck, windowTarget, documentTarget
} = {}) {
  if (typeof recheck !== 'function' ||
      [windowTarget, documentTarget].some(target =>
        typeof target?.addEventListener !== 'function' ||
        typeof target?.removeEventListener !== 'function'))
    throw Error('account-admission-blocked');
  let active = true;
  let unsubscribe;
  const check = () => { if (active) recheck(); };
  const storage = event => {
    if (event.key === ACCOUNT_DELETION_RECOVERY_KEY || event.key === null) check();
  };
  const visibility = () => {
    if (documentTarget.visibilityState === 'visible') check();
  };
  const registrations = [
    [windowTarget, 'storage', storage],
    [windowTarget, 'focus', check],
    [windowTarget, 'pageshow', check],
    [documentTarget, 'visibilitychange', visibility]
  ];
  const installed = [];
  const detach = () => {
    if (!active) return;
    active = false;
    for (const [target, name, callback] of installed.reverse())
      target.removeEventListener(name, callback);
    if (typeof unsubscribe === 'function') unsubscribe();
  };
  try {
    for (const [target, name, callback] of registrations) {
      target.addEventListener(name, callback);
      installed.push([target, name, callback]);
    }
    if (typeof recovery?.subscribe === 'function') {
      unsubscribe = recovery.subscribe(check);
      if (typeof unsubscribe !== 'function') throw Error('account-admission-blocked');
    }
    check();
    return detach;
  } catch (error) {
    detach();
    throw error;
  }
}
