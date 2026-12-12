// Local-demo only: both server markers deny derived-memory access.
// Never use cached absence or pending local overlays as authorization.
import { doc, getDocFromServer, getDocsFromServer } from 'firebase/firestore';

export function memoryErasureRef(database, appId, ownerId) {
  return doc(database, 'artifacts', appId, 'users', ownerId, 'memoryControl', 'erasure');
}
export function memorySourceCleanupRef(database, appId, ownerId) {
  return doc(database, 'artifacts', appId, 'users', ownerId, 'memoryControl', 'sourceCleanup');
}

export function assertMemoryServerSnapshot(snapshot) {
  if (!snapshot || snapshot.metadata?.hasPendingWrites !== false ||
      snapshot.metadata?.fromCache !== false) {
    throw new Error('memory-unconfirmed-server-snapshot');
  }
  return snapshot;
}
export function assertMemoryErasureClear(snapshot) {
  if (!snapshot || typeof snapshot.exists !== 'function' ||
      snapshot.exists() !== false || snapshot.metadata?.hasPendingWrites !== false ||
      snapshot.metadata?.fromCache !== false) {
    throw new Error('memory-erasure-fenced');
  }
}

export async function requireMemoryErasureClear(erasureRef, sourceCleanupRef) {
  assertMemoryErasureClear(await getDocFromServer(erasureRef));
  assertMemoryErasureClear(await getDocFromServer(sourceCleanupRef));
}
export async function readMemoryDocument(ref) {
  return assertMemoryServerSnapshot(await getDocFromServer(ref));
}
export async function readMemoryQuery(query) {
  return assertMemoryServerSnapshot(await getDocsFromServer(query));
}
