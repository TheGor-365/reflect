import { ACCOUNT_ADMISSION_LOCK, createDemoOwnerAdmission, createDemoRecoveryAuthAdmission } from './accountDeletionAdmission';
import { createOwnerDeletionScope } from './accountDeletionOwnerScope';
import { createDemoOwnerLifecycle } from './accountDeletionOwnerLifecycle';
import { draftStorageKey } from './protectedDraft';
import { attachAccountRecoveryEvents } from './accountDeletionRecoveryEvents';
import { ACCOUNT_DELETION_RECOVERY_KEY, createAccountDeletionRecovery } from './accountDeletionRecovery.mjs';
import { createDemoAccountDeletionTransport } from '../api/accountDeletionTransport.mjs';

const uid = 'synthetic-owner';
const origin = 'http://127.0.0.1:18081';
const token = 'synthetic-token-00000000000000000000000';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a,b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
function memoryStorage() {
  const rows = new Map();
  return {
    getItem: k => rows.get(k) ?? null,
    setItem: (k,v) => rows.set(k,v),
    removeItem: k => rows.delete(k)
  };
}
// Deterministic FIFO shared/exclusive model. Not evidence of native browser behavior.
function lockModel() {
  const queue = [];
  let shared = 0, exclusive = false;
  const modes = [];
  function pump() {
    while (queue.length && !exclusive) {
      const next = queue[0];
      if (next.mode === 'exclusive' && shared) return;
      queue.shift();
      next.signal.removeEventListener('abort', next.abort);
      if (next.mode === 'exclusive') exclusive = true;
      else shared++;
      modes.push(next.mode);
      Promise.resolve().then(() => next.callback({ name: next.name, mode: next.mode })).then(
        value => finish(next, true, value),
        error => finish(next, false, error)
      );
    }
  }
  function finish(next, ok, value) {
    if (next.mode === 'exclusive') exclusive = false;
    else shared--;
    if (ok) next.resolve(value); else next.reject(value);
    pump();
  }
  return {
    modes, active: () => ({ shared, exclusive }),
    request(name, { mode, signal }, callback) {
      expect(name).toBe(ACCOUNT_ADMISSION_LOCK);
      return new Promise((resolve,reject) => {
        const next = { name,mode,signal,callback,resolve,reject };
        next.abort = () => {
          const i = queue.indexOf(next);
          if (i >= 0) queue.splice(i,1);
          reject(Error('queued-aborted'));
          pump();
        };
        if (signal.aborted) return reject(Error('queued-aborted'));
        signal.addEventListener('abort', next.abort, { once:true });
        queue.push(next);
        pump();
      });
    }
  };
}
function fixture({ ownerUid = uid, locks = lockModel(), storage = memoryStorage(),
  fetchImpl = vi.fn(async () => ({ status:202, json:async () => ({status:'accepted'}) })),
  waitMs = 1000, scope = createOwnerDeletionScope(ownerUid) } = {}) {
  const auth = { currentUser:{ uid:ownerUid,getIdToken:async () => token } };
  const recovery = createAccountDeletionRecovery({ storage });
  const transport = createDemoAccountDeletionTransport({ enabled:true,origin,auth,recovery,fetchImpl,
    getLimitedUseToken:async () => ({token}) });
  const options = {enabled:true,origin,ownerUid,auth,storage,locks,scope,transport,waitMs};
  return { admission:createDemoOwnerAdmission(options), options, auth, recovery, storage, locks, scope, fetchImpl };
}
const start = (tab, ownerUid = uid) => tab.admission.runDeletion('start',{ownerUid,confirmed:true});
const retry = tab => tab.admission.runDeletion('retry',{ownerUid:uid,confirmed:true});
const check = tab => tab.admission.runDeletion('checkStatus',{ownerUid:uid});
const attention = { outcome:'attention',status:'unconfirmed' };

test('AD6.5c.2 explicit loopback opt-in and missing lock/storage fail closed', () => {
  const { options } = fixture();
  expect(createDemoOwnerAdmission()).toBeNull();
  expect(() => createDemoOwnerAdmission({...options,origin:'https://example.com'})).toThrow();
  expect(() => createDemoOwnerAdmission({...options,locks:null})).toThrow();
  expect(() => createDemoOwnerAdmission({...options,storage:null})).toThrow();
});
test('AD6.5c.2 shared writer holds lock through settlement and preserves error', async () => {
  const tab = fixture();
  const running = deferred(), entered = deferred();
  const writer = tab.admission.runWriter(uid, () => {entered.resolve();return running.promise;});
  await entered.promise;
  expect(tab.locks.active()).toEqual({shared:1,exclusive:false});
  running.reject(Error('synthetic-writer'));
  await expect(writer).rejects.toThrow('synthetic-writer');
  expect(tab.locks.active()).toEqual({shared:0,exclusive:false});
  expect(await tab.admission.runWriter(uid,async()=>42)).toBe(42);
});
test('AD6.5c.2 two tabs drain admitted writer before intake and deny queued late writer', async () => {
  const a = fixture(), b = fixture({locks:a.locks,storage:a.storage});
  const active = deferred(), entered = deferred(), late = vi.fn();
  const writing = a.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const deleting = start(b);
  const queued = a.admission.runWriter(uid,late);
  const denied = expect(queued).rejects.toThrow();
  expect(b.scope.isOpen(uid)).toBe(false);
  expect(b.fetchImpl).not.toHaveBeenCalled();
  active.resolve('settled');
  await writing;
  expect(await deleting).toMatchObject({outcome:'accepted',status:'accepted'});
  await denied;
  expect(late).not.toHaveBeenCalled();
  expect(a.scope.isOpen(uid)).toBe(false);
  expect(a.locks.modes).toEqual(['shared','exclusive','shared']);
});
test('AD6.5c.2 two concurrent starts serialize the shared recovery slot', async () => {
  const a = fixture(), b = fixture({locks:a.locks,storage:a.storage});
  const [one,two] = await Promise.all([start(a),start(b)]);
  expect(one).toMatchObject({outcome:'accepted'});
  expect(two).toEqual(attention);
  expect(a.fetchImpl).toHaveBeenCalledOnce();
  expect(b.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.5c.2 lost response retains intent and denies writers across new instance', async () => {
  const a = fixture({fetchImpl:vi.fn(async()=>{throw Error('lost');})});
  expect(await start(a)).toMatchObject({outcome:'unknown',status:'unconfirmed'});
  const b = fixture({locks:a.locks,storage:a.storage});
  expect(b.scope.isOpen(uid)).toBe(false);
  await expect(b.admission.runWriter(uid,vi.fn())).rejects.toThrow();
  expect(b.recovery.inspect(uid).status).toBe('unconfirmed');
  expect(await retry(b)).toMatchObject({outcome:'accepted'});
  expect(b.recovery.inspect(uid).status).toBe('accepted');
});
test('AD6.5c.2 status observation is allowed while quarantined, no auto retry', async () => {
  const a = fixture({fetchImpl:vi.fn(async()=>{throw Error('lost');})});
  await start(a);
  const b = fixture({locks:a.locks,storage:a.storage,
    fetchImpl:vi.fn(async()=>({status:200,json:async()=>({status:'not-requested'})}))});
  expect(await check(b)).toMatchObject({outcome:'observed-not-requested'});
  expect(b.recovery.inspect(uid).status).toBe('unconfirmed');
  expect(b.fetchImpl).toHaveBeenCalledOnce();
  expect(b.fetchImpl.mock.calls[0][0]).toMatch(/\/status$/);
});
test('AD6.5c.2 global slot excludes competing foreign-owner intake and writer', async () => {
  const a = fixture(), b = fixture({ownerUid:'foreign-owner',locks:a.locks,storage:a.storage});
  const [one,two] = await Promise.all([start(a),start(b,'foreign-owner')]);
  expect(one).toMatchObject({outcome:'accepted'});
  expect(two).toEqual(attention);
  expect(b.fetchImpl).not.toHaveBeenCalled();
  await expect(b.admission.runWriter('foreign-owner',vi.fn())).rejects.toThrow();
  expect(b.recovery.inspect('foreign-owner').status).toBe('other-owner');
});
test('AD6.5c.2 malformed recovery and explicit recheck latch quarantine', async () => {
  const tab = fixture();
  tab.storage.setItem(ACCOUNT_DELETION_RECOVERY_KEY,'bad-json');
  expect(tab.admission.recheck()).toBe(false);
  tab.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  expect(tab.admission.recheck()).toBe(false);
  await expect(tab.admission.runWriter(uid,vi.fn())).rejects.toThrow();
  expect(tab.scope.isOpen(uid)).toBe(false);
});
test('AD6.5c.2 same-UID replacement while waiting denies queued intake', async () => {
  const a = fixture(), b = fixture({locks:a.locks,storage:a.storage});
  const active = deferred(), entered = deferred();
  const writing = a.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const deleting = start(b);
  b.auth.currentUser = {...b.auth.currentUser};
  active.resolve();
  await writing;
  expect(await deleting).toEqual(attention);
  expect(b.fetchImpl).not.toHaveBeenCalled();
  expect(b.recovery.inspect(uid).status).toBe('idle');
});
test('AD6.5c.2 acquisition timeout never marks a running writer drained', async () => {
  const a = fixture(), b = fixture({locks:a.locks,storage:a.storage,waitMs:20});
  const active = deferred(), entered = deferred();
  const writing = a.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  expect(await start(b)).toEqual(attention);
  expect(a.locks.active()).toEqual({shared:1,exclusive:false});
  expect(b.fetchImpl).not.toHaveBeenCalled();
  expect(b.recovery.inspect(uid).status).toBe('idle');
  active.resolve();
  await writing;
  expect(a.locks.active()).toEqual({shared:0,exclusive:false});
});
test('AD6.5c.2 unresolved raw scope work reports attention without intake', async () => {
  const tab = fixture({waitMs:20});
  const active = deferred();
  const raw = tab.scope.draftFence.run(uid,()=>active.promise);
  expect(await start(tab)).toEqual(attention);
  expect(tab.fetchImpl).not.toHaveBeenCalled();
  expect(tab.recovery.inspect(uid).status).toBe('idle');
  expect(tab.scope.isOpen(uid)).toBe(false);
  active.resolve();
  await raw;
});
test('AD6.5c.2 invalid confirmation or foreign UID does not seal valid workspace', async () => {
  const tab = fixture();
  expect(await tab.admission.runDeletion('start',{ownerUid:uid,confirmed:false})).toEqual(attention);
  expect(await start(tab,'foreign-owner')).toEqual(attention);
  expect(tab.scope.isOpen(uid)).toBe(true);
  expect(tab.fetchImpl).not.toHaveBeenCalled();
  expect(await tab.admission.runWriter(uid,()=>true)).toBe(true);
});


test('C1 recovery Auth is explicit loopback-only, lock and recovery required',()=>{
  const tab=fixture();
  const options={enabled:true,origin,recovery:tab.recovery,locks:tab.locks};
  expect(createDemoRecoveryAuthAdmission()).toBeNull();
  expect(()=>createDemoRecoveryAuthAdmission({...options,origin:'https://example.test'})).toThrow();
  expect(()=>createDemoRecoveryAuthAdmission({...options,locks:null})).toThrow();
  expect(()=>createDemoRecoveryAuthAdmission({...options,recovery:null})).toThrow();
});
test('C1 recovery Auth holds the shared protocol exclusive lock until SDK settlement',async()=>{
  const tab=fixture(), active=deferred(), entered=deferred();
  const gate=createDemoRecoveryAuthAdmission({enabled:true,origin,recovery:tab.recovery,locks:tab.locks});
  const running=gate.run(()=>{entered.resolve();return active.promise;});
  await entered.promise;
  expect(tab.locks.active()).toEqual({shared:0,exclusive:true});
  const deleting=start(tab);
  expect(tab.fetchImpl).not.toHaveBeenCalled();
  active.resolve('settled');
  await expect(running).resolves.toBe('settled');
  await expect(deleting).resolves.toMatchObject({outcome:'accepted'});
  expect(tab.locks.modes).toEqual(['exclusive','exclusive']);
});
test('C1 queued recovery Auth is denied after deletion intake',async()=>{
  const tab=fixture(), active=deferred(), entered=deferred(), sdk=vi.fn();
  const gate=createDemoRecoveryAuthAdmission({enabled:true,origin,recovery:tab.recovery,locks:tab.locks});
  const writer=tab.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const deleting=start(tab);
  const queued=expect(gate.run(sdk)).rejects.toThrow('account-admission-blocked');
  active.resolve(); await writer; await deleting; await queued;
  expect(sdk).not.toHaveBeenCalled();
  expect(gate.recheck()).toBe(false);
});
test('C1 recovery closure while Auth is running suppresses result and never reopens',async()=>{
  const tab=fixture(), active=deferred(), entered=deferred();
  const gate=createDemoRecoveryAuthAdmission({enabled:true,origin,recovery:tab.recovery,locks:tab.locks});
  const running=expect(gate.run(()=>{entered.resolve();return active.promise;})).rejects.toThrow('account-admission-blocked');
  await entered.promise;
  tab.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  expect(gate.recheck()).toBe(false);
  expect(tab.locks.active().exclusive).toBe(true);
  tab.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  active.resolve();await running;
  expect(gate.recheck()).toBe(false);
  expect(tab.locks.active().exclusive).toBe(false);
});
test('C1 recovery Auth times out only while queued',async()=>{
  const tab=fixture(), active=deferred(), entered=deferred(), sdk=vi.fn();
  const gate=createDemoRecoveryAuthAdmission({enabled:true,origin,recovery:tab.recovery,locks:tab.locks,waitMs:20});
  const writer=tab.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  await expect(gate.run(sdk)).rejects.toThrow();
  expect(sdk).not.toHaveBeenCalled();
  expect(tab.locks.active()).toEqual({shared:1,exclusive:false});
  active.resolve();await writer;
});


function eventFixture() {
  const windowTarget=new EventTarget(),documentTarget=new EventTarget();
  documentTarget.visibilityState='hidden';
  const storageEvent=key=>Object.assign(new Event('storage'),{key,newValue:'untrusted'});
  return {windowTarget,documentTarget,storageEvent};
}
test('C1 same-realm durable intent seals actual coordinator and detaches registered listener without network',async()=>{
  const tab=fixture(), events=eventFixture(), detached=vi.fn();
  tab.scope.registerDetach(uid,detached);
  const gate=createDemoRecoveryAuthAdmission({enabled:true,origin,recovery:tab.recovery,locks:tab.locks});
  const detach=attachAccountRecoveryEvents({...events,recovery:tab.recovery,recheck:()=>{
    tab.admission.recheck();gate.recheck();
  }});
  const other=createAccountDeletionRecovery({storage:tab.storage});
  other.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  expect(tab.scope.isOpen(uid)).toBe(false);
  expect(detached).toHaveBeenCalledExactlyOnceWith(true);
  expect(gate.recheck()).toBe(false);
  expect(tab.fetchImpl).not.toHaveBeenCalled();
  tab.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  events.windowTarget.dispatchEvent(events.storageEvent(null));
  expect(tab.admission.recheck()).toBe(false);
  expect(gate.recheck()).toBe(false);
  detach();
});
test('C1 storage, focus, pageshow and visible resume recheck only durable evidence',()=>{
  const tab=fixture(),events=eventFixture(),recheck=vi.fn(()=>tab.admission.recheck());
  const detach=attachAccountRecoveryEvents({...events,recovery:tab.recovery,recheck});
  expect(recheck).toHaveBeenCalledTimes(1);
  events.windowTarget.dispatchEvent(events.storageEvent('unrelated'));
  events.documentTarget.dispatchEvent(new Event('visibilitychange'));
  expect(recheck).toHaveBeenCalledTimes(1);
  events.windowTarget.dispatchEvent(events.storageEvent(ACCOUNT_DELETION_RECOVERY_KEY));
  events.windowTarget.dispatchEvent(events.storageEvent(null));
  events.windowTarget.dispatchEvent(new Event('focus'));
  events.windowTarget.dispatchEvent(new Event('pageshow'));
  expect(recheck).toHaveBeenCalledTimes(5);
  expect(tab.scope.isOpen(uid)).toBe(true);
  tab.storage.setItem(ACCOUNT_DELETION_RECOVERY_KEY,'corrupt');
  events.documentTarget.visibilityState='visible';
  events.documentTarget.dispatchEvent(new Event('visibilitychange'));
  expect(recheck).toHaveBeenCalledTimes(6);
  expect(tab.scope.isOpen(uid)).toBe(false);
  detach();
});
test('C1 detached event adapter never rechecks a retired owner scope',()=>{
  const tab=fixture(),events=eventFixture(),recheck=vi.fn(()=>tab.admission.recheck());
  const detach=attachAccountRecoveryEvents({...events,recovery:tab.recovery,recheck});
  detach();detach();
  tab.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  events.windowTarget.dispatchEvent(events.storageEvent(null));
  events.windowTarget.dispatchEvent(new Event('focus'));
  events.windowTarget.dispatchEvent(new Event('pageshow'));
  events.documentTarget.visibilityState='visible';
  events.documentTarget.dispatchEvent(new Event('visibilitychange'));
  expect(recheck).toHaveBeenCalledOnce();
  expect(tab.fetchImpl).not.toHaveBeenCalled();
});
test('C1 event adapter on setup failure releases registered listeners',()=>{
  const tab=fixture(),events=eventFixture(),recheck=vi.fn(()=>{throw Error('synthetic');});
  expect(()=>attachAccountRecoveryEvents({...events,recovery:tab.recovery,recheck})).toThrow('synthetic');
  tab.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  events.windowTarget.dispatchEvent(new Event('focus'));
  expect(recheck).toHaveBeenCalledOnce();
});


function lifecycleFixture() {
  const tab=fixture(),events=eventFixture();
  const options={...tab.options,...events};
  const lifecycle=createDemoOwnerLifecycle(options);
  return {...tab,...events,lifecycle,lifecycleOptions:options};
}
test('C1 lifecycle is explicitly enabled and only accepts the actual principal',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  expect(createDemoOwnerLifecycle()).toBeNull();
  expect(()=>createDemoOwnerLifecycle({...f.lifecycleOptions,origin:'https://example.test'})).toThrow();
  await l.observe({uid});
  expect(l.getSnapshot().status).toBe('pending');
  const ready=await l.observe(f.auth.currentUser);
  expect(ready.status).toBe('ready');
  expect(ready.scope.isOpen(uid)).toBe(true);
  expect((await l.observe(f.auth.currentUser)).scope).toBe(ready.scope);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  await l.dispose();
});
test('C1 lifecycle seals and detaches old owner synchronously and waits for admitted work before new scope',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  const old=(await l.observe(f.auth.currentUser)).scope;
  const running=deferred(),entered=deferred(),detach=vi.fn();
  old.registerDetach(uid,detach);
  const work=old.runWriter(uid,()=>{entered.resolve();return running.promise;});
  await entered.promise;
  const next={uid:'new-owner'};
  f.auth.currentUser=next;
  const transition=l.observe(next);
  expect(old.isOpen(uid)).toBe(false);
  expect(detach).toHaveBeenCalledExactlyOnceWith(true);
  expect(l.getSnapshot().status).toBe('pending');
  await expect(old.runWriter(uid,vi.fn())).rejects.toThrow();
  running.resolve();await work;
  const ready=await transition;
  expect(ready.status).toBe('ready');
  expect(ready.scope.isOpen(next.uid)).toBe(true);
  expect(ready.scope).not.toBe(old);
  await l.dispose();
});
test('C1 lifecycle waits for global Auth lock and rejects superseded observations',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  const active=deferred(),entered=deferred();
  const authWork=l.authAdmission.run(()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const first={uid:'first'},next={uid:'next'};
  f.auth.currentUser=first;
  const stale=l.observe(first);
  f.auth.currentUser=next;
  const latest=l.observe(next);
  expect(l.getSnapshot().status).toBe('pending');
  active.resolve();await authWork;
  await stale;
  expect((await latest).scope.isOpen('next')).toBe(true);
  expect(l.getSnapshot().scope.isOpen('first')).toBe(false);
  await l.dispose();
});
test('C1 queued null observation superseded by Auth before observer delivery does not quarantine',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  f.auth.currentUser=null;
  const active=deferred(),entered=deferred();
  const authWork=l.authAdmission.run(async()=>{entered.resolve();await active.promise;});
  await entered.promise;
  const stale=l.observe(null);
  // Wait for the observation to request the exclusive barrier while
  // currentUser is still null. The real Auth update may occur before
  // onAuthStateChanged delivers the new principal to this lifecycle.
  await Promise.resolve();
  const next={uid:'fresh-guest'};
  f.auth.currentUser=next;
  active.resolve();
  await authWork;
  expect((await stale).status).toBe('pending');
  expect(l.getSnapshot().scope).toBeUndefined();
  expect(l.authAdmission.recheck()).toBe(true);
  expect((await l.observe(next)).scope.isOpen(next.uid)).toBe(true);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  await l.dispose();
});
test('C1 lifecycle replaces same-UID principal with fresh scope and never reuses retired authority',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle,original=f.auth.currentUser;
  const old=(await l.observe(original)).scope;
  const replacement={...original};
  f.auth.currentUser=replacement;
  const ready=await l.observe(replacement);
  expect(old.isOpen(uid)).toBe(false);
  expect(ready.scope).not.toBe(old);
  expect(ready.scope.isOpen(uid)).toBe(true);
  f.auth.currentUser=null;
  expect((await l.observe(null)).status).toBe('signed-out');
  expect(ready.scope.isOpen(uid)).toBe(false);
  f.auth.currentUser=original;
  const fresh=await l.observe(original);
  expect(fresh.scope).not.toBe(old);
  expect(fresh.scope).not.toBe(ready.scope);
  await l.dispose();
});
test('C1 durable recovery closes current lifecycle and cannot reopen for another identity',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  const old=(await l.observe(f.auth.currentUser)).scope;
  const detach=vi.fn();old.registerDetach(uid,detach);
  f.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  expect(l.getSnapshot().status).toBe('attention');
  expect(detach).toHaveBeenCalledExactlyOnceWith(true);
  f.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  f.auth.currentUser={uid:'next'};
  expect((await l.observe(f.auth.currentUser)).status).toBe('attention');
  expect(old.isOpen(uid)).toBe(false);
  await l.dispose();
});
test('C1 failed detachment blocks new scope instead of reporting safe handoff',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  const old=(await l.observe(f.auth.currentUser)).scope;
  old.registerDetach(uid,()=>{throw Error('synthetic');});
  f.auth.currentUser={uid:'next'};
  expect((await l.observe(f.auth.currentUser)).status).toBe('attention');
  expect(old.isOpen(uid)).toBe(false);
  await l.dispose();
});
test('C1 disposed lifecycle never publishes a pending scope',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle,active=deferred(),entered=deferred();
  const authWork=l.authAdmission.run(()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const pending=l.observe(f.auth.currentUser);
  const rejected=expect(authWork).rejects.toThrow('account-admission-blocked');
  await l.dispose();
  const sdk=vi.fn();
  await expect(l.authAdmission.run(sdk)).rejects.toThrow('account-admission-blocked');
  expect(sdk).not.toHaveBeenCalled();
  expect(f.locks.active().exclusive).toBe(true);
  active.resolve();await rejected;await pending;
  expect(f.locks.active().exclusive).toBe(false);
  expect(l.getSnapshot()).toEqual({status:'attention'});
  expect((await l.observe(f.auth.currentUser)).status).toBe('attention');
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('C1 focus retires stale principal without silently admitting replacement',async()=>{
  const f=lifecycleFixture(),l=f.lifecycle;
  const old=(await l.observe(f.auth.currentUser)).scope;
  f.auth.currentUser={uid:'next'};
  f.windowTarget.dispatchEvent(new Event('focus'));
  expect(old.isOpen(uid)).toBe(false);
  expect(l.getSnapshot().status).toBe('pending');
  expect((await l.observe(f.auth.currentUser)).scope.isOpen('next')).toBe(true);
  await l.dispose();
});


function cleanupFixture(options = {}, enabled = true) {
  const first=draftStorageKey(uid,'diary/new'),second=draftStorageKey(uid,'session/new');
  const foreign=draftStorageKey('foreign-owner','diary/new');
  const rows=new Map([[first,'opaque-one'],[second,'opaque-two'],[foreign,'foreign'],['reflect-theme','dark'],['firebase:authUser:synthetic','sdk']]);
  const storage={get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),
    removeItem:vi.fn(k=>rows.delete(k)),clear:vi.fn()};
  const tab=fixture({...options,storage});
  const admission=createDemoOwnerAdmission({...tab.options,cleanupAcceptedDrafts:enabled});
  return {...tab,admission,rows,first,second,foreign};
}
test('AD6.5c.4 correlated acceptance cleans only owner drafts under exclusive lock after drain',async()=>{
  const f=cleanupFixture(),active=deferred(),entered=deferred(),detached=vi.fn();
  f.scope.registerDetach(uid,detached);
  const writer=f.admission.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const deleting=start(f);
  expect(f.scope.isOpen(uid)).toBe(false);
  expect(detached).toHaveBeenCalledExactlyOnceWith(true);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.storage.removeItem).not.toHaveBeenCalled();
  const lockStates=[];
  f.storage.removeItem.mockImplementation(k=>{lockStates.push(f.locks.active());f.rows.delete(k);});
  active.resolve();await writer;
  expect(await deleting).toEqual({outcome:'accepted',status:'accepted',localCleanup:'owner-drafts-cleared'});
  expect(lockStates).toEqual([{shared:0,exclusive:true},{shared:0,exclusive:true}]);
  expect(f.storage.removeItem.mock.calls).toEqual([[f.first],[f.second]]);
  expect(f.rows.get(f.foreign)).toBe('foreign');
  expect(f.rows.get('reflect-theme')).toBe('dark');
  expect(f.rows.get('firebase:authUser:synthetic')).toBe('sdk');
  expect(f.storage.clear).not.toHaveBeenCalled();
  expect(f.recovery.inspect(uid).status).toBe('accepted');
});
test('AD6.5c.4 uncertain intake preserves drafts; explicit authenticated status can clean them',async()=>{
  const fetchImpl=vi.fn().mockRejectedValueOnce(Error('lost'))
    .mockResolvedValueOnce({status:200,json:async()=>({status:'accepted'})});
  const f=cleanupFixture({fetchImpl});
  expect(await start(f)).toMatchObject({outcome:'unknown'});
  expect(f.storage.removeItem).not.toHaveBeenCalled();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(await check(f)).toEqual({outcome:'accepted',status:'accepted',localCleanup:'owner-drafts-cleared'});
  expect(f.storage.removeItem).toHaveBeenCalledTimes(2);
  expect(f.fetchImpl.mock.calls[1][0]).toMatch(/\/status$/);
});
test('AD6.5c.4 preexisting or concurrently fabricated accepted marker alone never authorizes cleanup',async()=>{
  const f=cleanupFixture();
  f.fetchImpl.mockImplementationOnce(async()=>{
    f.storage.setItem(ACCOUNT_DELETION_RECOVERY_KEY,JSON.stringify({schemaVersion:1,uid,phase:'accepted'}));
    return {status:503,json:async()=>({error:'unavailable'})};
  });
  expect(await start(f)).toEqual(attention);
  expect(f.storage.removeItem).not.toHaveBeenCalled();
  expect(await start(f)).toEqual(attention);
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});
test('AD6.5c.4 failed listener detach denies intake and cleanup',async()=>{
  const f=cleanupFixture();
  f.scope.registerDetach(uid,()=>{throw Error('synthetic');});
  expect(await start(f)).toEqual(attention);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});
test('AD6.5c.4 partial local cleanup failure never downgrades correlated acceptance or retries',async()=>{
  const f=cleanupFixture();
  f.storage.removeItem.mockImplementationOnce(k=>f.rows.delete(k))
    .mockImplementationOnce(()=>{throw Error('synthetic');});
  expect(await start(f)).toEqual({outcome:'accepted',status:'accepted',localCleanup:'attention'});
  expect(f.rows.has(f.first)).toBe(false);
  expect(f.rows.has(f.second)).toBe(true);
  expect(f.rows.has(f.foreign)).toBe(true);
  expect(f.recovery.inspect(uid).status).toBe('accepted');
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});
test('AD6.5c.4 changed Auth principal during cleanup stops further removal and result publication',async()=>{
  const f=cleanupFixture();
  f.storage.removeItem.mockImplementationOnce(k=>{f.rows.delete(k);f.auth.currentUser={...f.auth.currentUser};});
  expect(await start(f)).toEqual(attention);
  expect(f.storage.removeItem).toHaveBeenCalledOnce();
  expect(f.rows.has(f.second)).toBe(true);
  expect(f.rows.has(f.foreign)).toBe(true);
});
test('AD6.5c.4 cleanup remains explicitly off by default and invalid capability is refused',async()=>{
  const f=cleanupFixture({},false);
  expect(()=>createDemoOwnerAdmission({...f.options,cleanupAcceptedDrafts:'true'})).toThrow();
  const legacy=createDemoOwnerAdmission(f.options);
  expect(await legacy.runDeletion('start',{ownerUid:uid,confirmed:true})).toEqual({outcome:'accepted',status:'accepted'});
  expect(f.storage.removeItem).not.toHaveBeenCalled();
});


function retainedFixture(options = {}, pending = false) {
  const f=cleanupFixture(),events=eventFixture();
  if(pending) f.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  const reauthenticate=vi.fn(async()=>true);
  const lifecycle=createDemoOwnerLifecycle({...f.options,...events,enableDeletionLane:true,
    cleanupAcceptedDrafts:true,reauthenticate,...options});
  return {...f,...events,lifecycle,reauthenticate};
}
const laneInput={ownerUid:uid,confirmed:true,password:'synthetic-password'};
test('AD6.5c.4 retained lane requires explicit opt-in and reauth capability',async()=>{
  const f=lifecycleFixture();
  expect(()=>createDemoOwnerLifecycle({...f.lifecycleOptions,enableDeletionLane:true})).toThrow();
  await f.lifecycle.observe(f.auth.currentUser);
  expect(f.lifecycle.getDeletionLane(f.auth.currentUser)).toBeUndefined();
  await f.lifecycle.dispose();
});
test('AD6.5c.4 retained lane seals workspace, waits writer and reauthenticates under same exclusive lock',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  const scope=(await l.observe(user)).scope,lane=l.getDeletionLane(user);
  const active=deferred(),entered=deferred();
  const work=scope.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  f.reauthenticate.mockImplementationOnce(async()=>{expect(f.locks.active()).toEqual({shared:0,exclusive:true});return true;});
  const deletion=lane.run('start',laneInput);
  expect(scope.isOpen(uid)).toBe(false);
  expect(l.getSnapshot().status).toBe('attention');
  expect(l.getDeletionLane(user)).toBe(lane);
  expect(f.reauthenticate).not.toHaveBeenCalled();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  active.resolve();await work;
  expect(await deletion).toEqual({outcome:'accepted',status:'accepted',localCleanup:'owner-drafts-cleared'});
  expect(f.reauthenticate).toHaveBeenCalledExactlyOnceWith({auth:f.auth,owner:user,ownerUid:uid,password:'synthetic-password',confirmed:true});
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(l.getSnapshot().scope).toBeUndefined();
  await l.dispose();
});
test('AD6.5c.4 failed reauth never sends; renewed explicit start cannot reopen workspace',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  const scope=(await l.observe(user)).scope,lane=l.getDeletionLane(user);
  f.reauthenticate.mockRejectedValueOnce(Error('synthetic'));
  expect(await lane.run('start',laneInput)).toEqual(attention);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.recovery.inspect(uid).status).toBe('idle');
  expect(l.getDeletionLane(user)).toBe(lane);
  expect(scope.isOpen(uid)).toBe(false);
  expect(await lane.run('start',{...laneInput,confirmed:false})).toEqual(attention);
  expect(await lane.run('start',laneInput)).toMatchObject({outcome:'accepted'});
  expect(f.reauthenticate).toHaveBeenCalledTimes(2);
  expect(l.getSnapshot().status).toBe('attention');
  await l.dispose();
});
test('AD6.5c.4 fresh pending recovery exposes status lane without creating workspace or auto dispatch',async()=>{
  const f=retainedFixture({},true),l=f.lifecycle,user=f.auth.currentUser;
  expect((await l.observe(user)).status).toBe('attention');
  const lane=l.getDeletionLane(user);
  expect(l.getSnapshot().scope).toBeUndefined();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(await lane.run('start',laneInput)).toEqual(attention);
  f.fetchImpl.mockResolvedValueOnce({status:200,json:async()=>({status:'accepted'})});
  expect(await lane.run('checkStatus',{ownerUid:uid,password:'synthetic-password'})).toMatchObject({outcome:'accepted',localCleanup:'owner-drafts-cleared'});
  expect(f.fetchImpl.mock.calls[0][0]).toMatch(/\/status$/);
  await l.dispose();
});
test('AD6.5c.4 retained lane rejects foreign or replaced principal even during reauth',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  await l.observe(user);const lane=l.getDeletionLane(user);
  f.reauthenticate.mockImplementationOnce(async()=>{f.auth.currentUser={...user};return true;});
  expect(await lane.run('start',laneInput)).toEqual(attention);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(l.getDeletionLane(f.auth.currentUser)).toBeUndefined();
  f.auth.currentUser=user;await l.observe(user);
  expect(l.getDeletionLane(user)).toBeUndefined();
  expect(await lane.run('start',laneInput)).toEqual(attention);
  await l.dispose();
});
test('AD6.5c.4 clearing pending marker never grants retained fresh start',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  await l.observe(user);const lane=l.getDeletionLane(user);
  f.fetchImpl.mockRejectedValueOnce(Error('lost'));
  expect(await lane.run('start',laneInput)).toMatchObject({outcome:'unknown'});
  f.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  expect(await lane.run('start',laneInput)).toEqual(attention);
  expect(l.getDeletionLane(user)).toBeUndefined();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  await l.dispose();
});
test('AD6.5c.4 disposal while queued denies reauth and dispatch without releasing active writer',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  const scope=(await l.observe(user)).scope,lane=l.getDeletionLane(user);
  const active=deferred(),entered=deferred();
  const work=scope.runWriter(uid,()=>{entered.resolve();return active.promise;});
  await entered.promise;
  const deletion=lane.run('start',laneInput);
  const disposed=l.dispose();
  expect(f.locks.active().shared).toBe(1);
  active.resolve();await work;await disposed;
  expect(await deletion).toEqual(attention);
  expect(f.reauthenticate).not.toHaveBeenCalled();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.5c.4 retained lane does not reconstruct foreign or accepted recovery',async()=>{
  const f=retainedFixture({},true),l=f.lifecycle,user=f.auth.currentUser;
  f.auth.currentUser={uid:'foreign-owner'};
  await l.observe(f.auth.currentUser);
  expect(l.getDeletionLane(f.auth.currentUser)).toBeUndefined();
  f.recovery.observeResponse({ownerUid:uid,operation:'intake',httpStatus:202,body:{status:'accepted'}});
  f.auth.currentUser=user;await l.observe(user);
  expect(l.getDeletionLane(user)).toBeUndefined();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.storage.removeItem).not.toHaveBeenCalled();
  await l.dispose();
});


test('AD6.5c.4 observed and removed recovery during reauth cannot authorize fresh dispatch',async()=>{
  const f=retainedFixture(),l=f.lifecycle,user=f.auth.currentUser;
  await l.observe(user);const lane=l.getDeletionLane(user);
  const active=deferred(),entered=deferred();
  f.reauthenticate.mockImplementationOnce(()=>{entered.resolve();return active.promise;});
  const deleting=lane.run('start',laneInput);
  await entered.promise;
  f.recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true});
  f.storage.removeItem(ACCOUNT_DELETION_RECOVERY_KEY);
  active.resolve(true);
  expect(await deleting).toEqual(attention);
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(l.getDeletionLane(user)).toBeUndefined();
  await l.dispose();
});
