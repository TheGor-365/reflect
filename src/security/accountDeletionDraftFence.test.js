import { webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createOwnerDraftFence } from './accountDeletionDraftFence';
import { openProtectedDraft, draftStorageKey, discardProtectedDraft } from './protectedDraft';
import { cleanupAcceptedOwnerDrafts } from './accountDeletionLocalDrafts';
import { createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';

const uid = 'synthetic-owner';
const other = 'synthetic-other';
const surface = 'diary-new';
const phrase = 'Synthetic separate draft phrase 2026!';
const blocked = 'protected-draft-owner-fenced';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function fixture() {
  const map = new Map();
  const storage = {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => map.get(k) ?? null,
    setItem: vi.fn((k,v) => map.set(k,v)),
    removeItem: vi.fn(k => map.delete(k))
  };
  const fence = createOwnerDraftFence(uid);
  const open = (patch = {}) => openProtectedDraft({
    uid, surface, passphrase: phrase, storage, cryptoApi: webcrypto, draftFence: fence, ...patch
  });
  function pauseCrypto(method) {
    const entered = deferred();
    const release = deferred();
    const subtle = Object.fromEntries(['importKey','deriveKey','encrypt','decrypt'].map(name =>
      [name, (...args) => webcrypto.subtle[name](...args)]));
    subtle[method] = async (...args) => {
      entered.resolve();
      await release.promise;
      return webcrypto.subtle[method](...args);
    };
    return { entered, release, api: { subtle, getRandomValues: a => webcrypto.getRandomValues(a) } };
  }
  return { storage, map, fence, open, pauseCrypto };
}
describe('AD6.5b.1 same-context protected draft fence', () => {
  it('denies invalid owners, foreign operations and foreign sealing', async () => {
    expect(() => createOwnerDraftFence('bad:uid')).toThrow(blocked);
    const f = fixture();
    await expect(f.open({ uid: other })).rejects.toThrow(blocked);
    expect(() => f.fence.sealAndDrain(other)).toThrow(blocked);
    expect(() => f.fence.inspect(other)).toThrow(blocked);
    expect(f.fence.inspect(uid)).toEqual({ sealed: false, pending: 0, drained: false });
  });
  it('seals synchronously, rejects new work and never reopens', async () => {
    const f = fixture();
    const drained = f.fence.sealAndDrain(uid);
    expect(f.fence.inspect(uid)).toEqual({ sealed: true, pending: 0, drained: true });
    await expect(f.open()).rejects.toThrow(blocked);
    expect(() => discardProtectedDraft(uid, surface, f.storage, f.fence)).toThrow(blocked);
    expect(f.fence.sealAndDrain(uid)).toBe(drained);
    await drained;
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.storage.removeItem).not.toHaveBeenCalled();
  });
  it('awaits in-flight operations including rejection, with no pending counter leak', async () => {
    const f = fixture();
    const work = deferred();
    const operation = f.fence.run(uid, () => work.promise);
    const failure = expect(operation).rejects.toThrow('synthetic-failure');
    const drained = f.fence.sealAndDrain(uid);
    expect(f.fence.inspect(uid)).toEqual({ sealed: true, pending: 1, drained: false });
    work.reject(Error('synthetic-failure'));
    await failure;
    await drained;
    expect(f.fence.inspect(uid)).toEqual({ sealed: true, pending: 0, drained: true });
  });
  it('unlocked handles cannot write, discard or reveal recovered data after sealing', async () => {
    const f = fixture();
    const h = await f.open();
    await h.write({ text: 'synthetic' });
    const restored = await f.open();
    expect(restored.recovered.text).toBe('synthetic');
    await f.fence.sealAndDrain(uid);
    await expect(h.write({ text: 'late' })).rejects.toThrow(blocked);
    expect(() => h.discard()).toThrow(blocked);
    expect(() => restored.recovered).toThrow(blocked);
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
  });
  it('blocks late encryption of a previously empty slot and waits for it before cleanup', async () => {
    const f = fixture();
    const pause = f.pauseCrypto('encrypt');
    const handle = await f.open({ cryptoApi: pause.api });
    const writing = handle.write({ text: 'late private synthetic text' });
    const failure = expect(writing).rejects.toThrow(blocked);
    await pause.entered.promise;
    const drained = f.fence.sealAndDrain(uid);
    expect(f.fence.inspect(uid).pending).toBe(1);
    expect(f.fence.inspect(uid).drained).toBe(false);
    pause.release.resolve();
    await failure;
    await drained;
    expect(f.map.has(draftStorageKey(uid, surface))).toBe(false);
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it('blocks late unlock during key derivation and drains the open operation', async () => {
    const f = fixture();
    const pause = f.pauseCrypto('deriveKey');
    const opening = f.open({ cryptoApi: pause.api });
    const failure = expect(opening).rejects.toThrow(blocked);
    await pause.entered.promise;
    const drained = f.fence.sealAndDrain(uid);
    expect(f.fence.inspect(uid).pending).toBe(1);
    pause.release.resolve();
    await failure;
    await drained;
    expect(f.fence.inspect(uid).drained).toBe(true);
  });
  it('blocks late plaintext recovery during decryption', async () => {
    const f = fixture();
    const h = await f.open();
    await h.write({ text: 'synthetic' });
    const pause = f.pauseCrypto('decrypt');
    const opening = f.open({ cryptoApi: pause.api });
    const failure = expect(opening).rejects.toThrow(blocked);
    await pause.entered.promise;
    const drained = f.fence.sealAndDrain(uid);
    pause.release.resolve();
    await failure;
    await drained;
    expect(f.fence.inspect(uid).pending).toBe(0);
  });
  it('drains all concurrent surfaces before existing owner cleanup, preserving other owner', async () => {
    const f = fixture();
    const h = await f.open();
    await h.write({ text: 'existing synthetic' });
    const foreignFence = createOwnerDraftFence(other);
    const foreign = await f.open({ uid: other, draftFence: foreignFence });
    await foreign.write({ text: 'foreign synthetic' });
    const original = f.map.get(draftStorageKey(other, surface));
    const a = f.pauseCrypto('encrypt'), b = f.pauseCrypto('encrypt');
    const first = await f.open({ surface: 'one', cryptoApi: a.api });
    const second = await f.open({ surface: 'two', cryptoApi: b.api });
    const p1 = expect(first.write({ text: 'late one' })).rejects.toThrow(blocked);
    const p2 = expect(second.write({ text: 'late two' })).rejects.toThrow(blocked);
    await Promise.all([a.entered.promise,b.entered.promise]);
    const recovery = createAccountDeletionRecovery({ storage: f.storage });
    recovery.begin({ ownerUid: uid, currentUid: uid, confirmed: true });
    recovery.observeResponse({ ownerUid: uid, operation: 'intake', httpStatus: 202, body: { status: 'accepted' } });
    const drained = f.fence.sealAndDrain(uid);
    expect(f.fence.inspect(uid).pending).toBe(2);
    a.release.resolve(); await p1;
    expect(f.fence.inspect(uid).drained).toBe(false);
    b.release.resolve(); await p2; await drained;
    expect(cleanupAcceptedOwnerDrafts({ storage: f.storage, ownerUid: uid, currentUid: uid,
      writersQuiesced: f.fence.inspect(uid).drained })).toEqual({ status: 'owner-drafts-cleared', removed: 1 });
    expect(f.map.get(draftStorageKey(other, surface))).toBe(original);
    expect(recovery.inspect(uid).status).toBe('accepted');
    await foreign.write({ text: 'foreign later' });
    await expect(first.write({ text: 'after cleanup' })).rejects.toThrow(blocked);
    expect(f.map.has(draftStorageKey(uid, 'one'))).toBe(false);
  });
  it('explicit malformed fence fails closed rather than silently falling back', async () => {
    const f = fixture();
    await expect(f.open({ draftFence: null })).rejects.toThrow();
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });
});
