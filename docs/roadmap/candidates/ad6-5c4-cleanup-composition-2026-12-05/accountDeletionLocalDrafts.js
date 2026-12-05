import { DRAFT_PREFIX, draftStorageKey } from './protectedDraft.js';
import { createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';

const UID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_KEYS = 10000;
const attention = () => Object.freeze({ status: 'attention' });

// AD6.5a isolated browser draft cleanup only. The composition must first
// establish correlated acceptance, fence owner writes, quiesce active writers
// and detach listeners. The boolean is a caller precondition, NOT evidence of
// that fence. Local recovery is not server authority. Never invoke in production
// until AD6.5/6.6/6.7 complete. No global storage/SDK clearing or remote deletion.
export function cleanupAcceptedOwnerDrafts({
  storage, ownerUid, currentUid, writersQuiesced = false, isCurrent = () => true
} = {}) {
  if (writersQuiesced !== true || typeof ownerUid !== 'string' ||
      !UID.test(ownerUid) || ownerUid !== currentUid || typeof isCurrent !== 'function' ||
      typeof storage?.key !== 'function' ||
      typeof storage?.removeItem !== 'function') return attention();

  const recovery = createAccountDeletionRecovery({ storage });
  const accepted = () => isCurrent() === true && recovery.inspect(ownerUid).status === 'accepted';
  const prefix = DRAFT_PREFIX + encodeURIComponent(ownerUid) + ':';

  function inventory() {
    const size = storage.length;
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_KEYS) throw Error();
    const seen = new Set();
    const targets = [];
    for (let i = 0; i < size; i++) {
      const key = storage.key(i);
      if (typeof key !== 'string' || seen.has(key)) throw Error();
      seen.add(key);
      if (!key.startsWith(prefix)) continue;
      const surface = decodeURIComponent(key.slice(prefix.length));
      if (draftStorageKey(ownerUid, surface) !== key) throw Error();
      targets.push(key);
    }
    if (storage.length !== size) throw Error();
    return targets;
  }

  try {
    if (!accepted()) return attention();
    // Complete enumeration before deleting anything. Never enumerate by index
    // while removing, and never interpret ciphertext or expose key names.
    const targets = inventory();
    if (!accepted()) return attention();
    for (const key of targets) {
      if (!accepted()) return attention();
      storage.removeItem(key);
      if (storage.getItem(key) !== null) return attention();
    }
    if (!accepted() || inventory().length !== 0) return attention();
    return Object.freeze({ status: 'owner-drafts-cleared', removed: targets.length });
  } catch {
    // Partial cleanup is possible after storage failures. Retry is idempotent
    // only after the composition re-establishes all prerequisites.
    return attention();
  }
}
