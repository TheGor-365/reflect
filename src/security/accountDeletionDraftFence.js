// AD6.5b.1: isolated same-context owner fence, explicitly injected.
// Not a cross-tab lock or server deletion authority. No automatic reopening.
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const blocked = () => new Error('protected-draft-owner-fenced');
export function createOwnerDraftFence(ownerUid) {
  if (typeof ownerUid !== 'string' || !UID.test(ownerUid)) throw blocked();
  let sealed = false;
  let pending = 0;
  let resolveDrain;
  const drained = new Promise(resolve => { resolveDrain = resolve; });
  function assertOpen(uid) {
    if (uid !== ownerUid || sealed) throw blocked();
  }
  async function run(uid, operation) {
    assertOpen(uid);
    if (typeof operation !== 'function') throw blocked();
    pending++;
    try {
      return await operation();
    } finally {
      pending--;
      if (sealed && pending === 0) resolveDrain();
    }
  }
  function sealAndDrain(uid) {
    if (uid !== ownerUid) throw blocked();
    sealed = true;
    if (pending === 0) resolveDrain();
    return drained;
  }
  function inspect(uid) {
    if (uid !== ownerUid) throw blocked();
    return Object.freeze({ sealed, pending, drained: sealed && pending === 0 });
  }
  return Object.freeze({ assertOpen, run, sealAndDrain, inspect });
}
