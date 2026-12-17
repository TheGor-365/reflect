import { createOwnerDraftFence } from './accountDeletionDraftFence';

// AD6.5b.2: explicit, same-context UI quarantine capability.
// No deletion authority, storage mutation, Auth action or automatic reopening.
// The caller must bind one stable instance to one owner and establish the
// appropriate lifecycle evidence before invoking sealAndDrain.
export function createOwnerDeletionScope(ownerUid) {
  const fence = createOwnerDraftFence(ownerUid);
  const draftFence = Object.freeze({ assertOpen: fence.assertOpen, run: fence.run });
  const subscribers = new Set();
  const detachments = new Set();
  let sealed = false;
  let detachFailed = false;
  let completion;
  const getSnapshot = () => sealed;
  const isOpen = uid => uid === ownerUid && !sealed;
  const subscribe = notify => {
    subscribers.add(notify);
    return () => subscribers.delete(notify);
  };
  function registerDetach(uid, detach) {
    if (uid !== ownerUid || typeof detach !== 'function') throw Error('owner-scope-mismatch');
    let released = false;
    function release(quarantined = false) {
      if (released) return;
      released = true;
      detachments.delete(release);
      try { detach(quarantined); }
      catch { detachFailed = true; }
    }
    if (sealed) release(true);
    else detachments.add(release);
    return () => release(false);
  }
  function sealAndDrain(uid) {
    if (uid !== ownerUid) throw Error('owner-scope-mismatch');
    if (completion) return completion;
    sealed = true;
    const drain = fence.sealAndDrain(uid);
    completion = drain.then(() => Object.freeze({
      status: detachFailed ? 'attention' : 'draft-drained-listeners-detached'
    }));
    // Close callbacks before React's commit; unmount is not a synchronous
    // acknowledgement of memory erasure. Report only registered listeners.
    for (const release of [...detachments]) release(true);
    for (const notify of [...subscribers]) {
      try { notify(); } catch { detachFailed = true; }
    }
    return completion;
  }
  return Object.freeze({ isOpen, getSnapshot, subscribe, registerDetach, sealAndDrain, draftFence });
}
