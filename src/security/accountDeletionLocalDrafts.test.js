import { cleanupAcceptedOwnerDrafts } from './accountDeletionLocalDrafts';
import { draftStorageKey } from './protectedDraft';
import { ACCOUNT_DELETION_RECOVERY_KEY, createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';

const owner = 'synthetic-owner';
const foreign = 'synthetic-owner-other';
const key = surface => draftStorageKey(owner, surface);
function fixture(accepted = true) {
  const map = new Map([
    [key('diary/new'), 'cipher-one'],
    [key('session/new'), 'cipher-two'],
    [draftStorageKey(foreign, 'diary/new'), 'foreign-cipher'],
    ['reflect-theme', 'dark'],
    ['reflect-explicitly-signed-out', '1'],
    ['firebase:authUser:synthetic', 'opaque-sdk-state'],
    ['unrelated', 'keep']
  ]);
  const storage = {
    get length() { return map.size; },
    key: vi.fn(i => [...map.keys()][i] ?? null),
    getItem: vi.fn(k => map.get(k) ?? null),
    setItem: vi.fn((k,v) => map.set(k,v)),
    removeItem: vi.fn(k => map.delete(k)),
    clear: vi.fn()
  };
  const recovery = createAccountDeletionRecovery({ storage });
  recovery.begin({ ownerUid: owner, currentUid: owner, confirmed: true });
  if (accepted) recovery.observeResponse({
    ownerUid: owner, operation: 'intake', httpStatus: 202, body: { status: 'accepted' }
  });
  const input = { storage, ownerUid: owner, currentUid: owner, writersQuiesced: true };
  return { map, storage, recovery, input };
}
test('AD6.5a clears only canonical exact owner draft keys and preserves all other state', () => {
  const f = fixture();
  const preserved = [...f.map].filter(([k]) => k !== key('diary/new') && k !== key('session/new'));
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'owner-drafts-cleared', removed: 2 });
  expect([...f.map]).toEqual(preserved);
  expect(f.storage.clear).not.toHaveBeenCalled();
  expect(f.storage.removeItem.mock.calls).toEqual([[key('diary/new')], [key('session/new')]]);
  expect(f.recovery.inspect(owner).status).toBe('accepted');
});
test('AD6.5a is idempotent with no target drafts left', () => {
  const f = fixture();
  cleanupAcceptedOwnerDrafts(f.input);
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'owner-drafts-cleared', removed: 0 });
});
test('AD6.5a unconfirmed acceptance never deletes drafts', () => {
  const f = fixture(false);
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a missing, wrong or invalid owner and missing quiescence deny before removal', () => {
  const f = fixture();
  for (const patch of [
    { currentUid: null }, { currentUid: foreign }, { ownerUid: foreign, currentUid: foreign },
    { ownerUid: 'bad:uid', currentUid: 'bad:uid' }, { writersQuiesced: false }
  ]) expect(cleanupAcceptedOwnerDrafts({ ...f.input, ...patch })).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a corrupt or absent recovery state fails closed', () => {
  const f = fixture();
  f.map.set(ACCOUNT_DELETION_RECOVERY_KEY, 'broken');
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  f.map.delete(ACCOUNT_DELETION_RECOVERY_KEY);
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a malformed same-owner key blocks before any destructive change', () => {
  const f = fixture();
  f.map.set('reflect:encrypted-draft:v1:' + owner + ':bad%ZZ', 'opaque');
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a noncanonical same-owner aliases block before deletion', () => {
  const f = fixture();
  f.map.set('reflect:encrypted-draft:v1:' + owner + ':diary%2fnew', 'opaque');
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a storage enumeration failures do not delete any key', () => {
  const f = fixture();
  f.storage.key.mockImplementationOnce(() => { throw Error('opaque'); });
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a duplicate enumeration fails before removal', () => {
  const f = fixture();
  f.storage.key.mockReturnValue(key('diary/new'));
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5a no-op removal cannot report success', () => {
  const f = fixture();
  f.storage.removeItem.mockImplementation(() => {});
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.map.has(key('diary/new'))).toBe(true);
});
test('AD6.5a partial storage failure returns attention and preserves recovery', () => {
  const f = fixture();
  f.storage.removeItem.mockImplementationOnce(k => f.map.delete(k))
    .mockImplementationOnce(() => { throw Error('opaque'); });
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.recovery.inspect(owner).status).toBe('accepted');
  expect(f.map.has(draftStorageKey(foreign, 'diary/new'))).toBe(true);
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'owner-drafts-cleared', removed: 1 });
});
test('AD6.5a changed recovery mid-cleanup prevents additional removals', () => {
  const f = fixture();
  f.storage.removeItem.mockImplementationOnce(k => {
    f.map.delete(k);
    f.map.set(ACCOUNT_DELETION_RECOVERY_KEY, JSON.stringify({ schemaVersion: 1, uid: foreign, phase: 'accepted' }));
  });
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
  expect(f.map.has(key('session/new'))).toBe(true);
});
test('AD6.5a newly created owner key during cleanup denies success', () => {
  const f = fixture();
  f.storage.removeItem.mockImplementationOnce(k => {
    f.map.delete(k);
    f.map.set(key('session/late'), 'late-cipher');
  });
  expect(cleanupAcceptedOwnerDrafts(f.input)).toEqual({ status: 'attention' });
  expect(f.map.has(key('session/late'))).toBe(true);
});
