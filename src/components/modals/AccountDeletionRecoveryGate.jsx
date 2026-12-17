import React, { useMemo, useSyncExternalStore } from 'react';
import AccountDeletionPanel from './AccountDeletionPanel';

// Mount outside OwnerDeletionBoundary. Caller supplies the actual observed
// principal independently of quarantined useAuth.user. No Auth observation,
// SDK call, automatic request or new lifecycle is created here.
export default function AccountDeletionRecoveryGate({ lifecycle, auth, principal, requested = false, onBack }) {
  const snapshot = useSyncExternalStore(lifecycle.subscribe,lifecycle.getSnapshot,lifecycle.getSnapshot);
  const actual = principal && auth.currentUser === principal ? principal : null;
  const lane = actual ? lifecycle.getDeletionLane(actual) : undefined;
  const demo = useMemo(()=>lane ? Object.freeze({enabled:true,auth,recovery:lifecycle.recovery,lane}) : undefined,
    [lane,auth,lifecycle]);
  if (!requested && snapshot.status !== 'attention') return null;
  return <AccountDeletionPanel user={actual} demo={demo}
    onBack={snapshot.status === 'ready' ? onBack : undefined}/>;
}
