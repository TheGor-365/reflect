// Local-demo only: a permanent owner erasure marker denies derived memory.
// Cached absence is not permission. Malformed present markers also deny.
import { doc, getDocFromServer } from 'firebase/firestore';

export function memoryErasureRef(database, appId, ownerId) {
  return doc(database, 'artifacts', appId, 'users', ownerId, 'memoryControl', 'erasure');
}

export function assertMemoryErasureClear(snapshot) {
  if (!snapshot || typeof snapshot.exists !== 'function' ||
      snapshot.exists() !== false || snapshot.metadata?.hasPendingWrites === true ||
      snapshot.metadata?.fromCache === true) {
    throw new Error('memory-erasure-fenced');
  }
}

export async function requireMemoryErasureClear(ref) {
  assertMemoryErasureClear(await getDocFromServer(ref));
}
