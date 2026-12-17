import React, { createContext, useContext, useSyncExternalStore } from 'react';

const OwnerDeletionContext = createContext(undefined);
export const useOwnerDeletionScope = () => useContext(OwnerDeletionContext);

function Quarantined() {
  return <div role="status">Доступ к рабочему пространству приостановлен. Завершение удаления не подтверждено.</div>;
}

function BoundWorkspace({ scope, ownerUid, children }) {
  const sealed = useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot);
  if (sealed || !scope.isOpen(ownerUid)) return <Quarantined/>;
  return <OwnerDeletionContext.Provider value={scope}>{children}</OwnerDeletionContext.Provider>;
}

// Explicit injection only. Invalid scope/mismatched owner fails closed.
// The auth hook must stay outside this boundary.
export function OwnerDeletionBoundary({ scope, ownerUid, children }) {
  if (!scope || ['subscribe','getSnapshot','isOpen','registerDetach'].some(k =>
    typeof scope[k] !== 'function') || !scope.draftFence) return <Quarantined/>;
  return <BoundWorkspace scope={scope} ownerUid={ownerUid}>{children}</BoundWorkspace>;
}
