import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { getIdToken, onAuthStateChanged, reload, signInAnonymously } from 'firebase/auth';
import { auth } from '../firebase/config';
import { useAuth } from './useAuth';
import { createDemoOwnerLifecycle } from '../security/accountDeletionOwnerLifecycle';
import { clearExplicitlySignedOut, setExplicitlySignedOut } from './accountSession';
import { ACCOUNT_DELETION_RECOVERY_KEY, createAccountDeletionRecovery } from '../security/accountDeletionRecovery.mjs';

vi.mock('../firebase/config', () => ({ auth: { currentUser: null } }));
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn(),
  signInAnonymously: vi.fn(),
  reload: vi.fn(), getIdToken: vi.fn()
}));

function AuthHarness() {
  const { user, isAuthReady, authError, signedOut, startGuestSession } = useAuth();
  return (
    <div>
      <span data-testid="uid">{user?.uid || 'none'}</span>
      <span data-testid="verified">{user?.emailVerified ? 'yes' : 'no'}</span>
      <span data-testid="ready">{isAuthReady ? 'ready' : 'pending'}</span>
      <span data-testid="signed-out">{signedOut ? 'yes' : 'no'}</span>
      <button type="button" onClick={startGuestSession}>Start guest</button>
      {authError && <p role="alert">{authError}</p>}
    </div>
  );
}

let onChange;
let onError;
beforeEach(() => {
  clearExplicitlySignedOut();
  vi.clearAllMocks();
  auth.currentUser = null;
  onAuthStateChanged.mockImplementation((_auth, callback, errorCallback) => {
    onChange = callback;
    onError = errorCallback;
    return vi.fn();
  });
});

afterEach(() => clearExplicitlySignedOut());

test('explicit signout shows a stable login gate, never creates a replacement guest', () => {
  setExplicitlySignedOut();
  render(<AuthHarness />);
  act(() => onChange(null));
  expect(screen.getByTestId('ready')).toHaveTextContent('ready');
  expect(screen.getByTestId('signed-out')).toHaveTextContent('yes');
  expect(screen.getByTestId('uid')).toHaveTextContent('none');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

test('on refresh a persisted signout still does not mint a guest', () => {
  setExplicitlySignedOut();
  const first = render(<AuthHarness />);
  act(() => onChange(null));
  first.unmount();
  render(<AuthHarness />);
  act(() => onChange(null));
  expect(signInAnonymously).not.toHaveBeenCalled();
  expect(screen.getByTestId('signed-out')).toHaveTextContent('yes');
});

test('explicitly choosing guest starts a new anonymous identity', async () => {
  setExplicitlySignedOut();
  signInAnonymously.mockResolvedValue({
    user: { uid: 'new-explicit-guest', isAnonymous: true }
  });
  render(<AuthHarness />);
  act(() => onChange(null));
  await act(async () => { screen.getByRole('button', { name: 'Start guest' }).click(); });
  expect(screen.getByTestId('uid')).toHaveTextContent('new-explicit-guest');
  expect(screen.getByTestId('signed-out')).toHaveTextContent('no');
  expect(signInAnonymously).toHaveBeenCalledTimes(1);
});

test('restored auth identity is reused without anonymous sign-in', () => {
  render(<AuthHarness />);
  act(() => onChange({ uid: 'existing-uid' }));
  expect(screen.getByTestId('uid').textContent).toBe('existing-uid');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

test('new anonymous user is signed in only once', async () => {
  signInAnonymously.mockResolvedValue({ user: { uid: 'new-uid' } });
  render(<AuthHarness />);
  act(() => onChange(null));
  act(() => onChange(null));
  await waitFor(() => expect(screen.getByTestId('uid').textContent).toBe('new-uid'));
  expect(signInAnonymously).toHaveBeenCalledTimes(1);
});

test('failed auth does not start an unbounded fallback cycle', async () => {
  signInAnonymously.mockRejectedValue({ code: 'auth/network-request-failed' });
  render(<AuthHarness />);
  act(() => onChange(null));
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.getByTestId('ready').textContent).toBe('ready');
  expect(signInAnonymously).toHaveBeenCalledTimes(1);
});

test('listener errors are visible and do not create identities', () => {
  render(<AuthHarness />);
  act(() => onError({ code: 'auth/network-request-failed' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(signInAnonymously).not.toHaveBeenCalled();
});

test('returning to Reflect automatically observes verified email without manual check or UID change', async () => {
  const linked = { uid: 'same-registered-uid', isAnonymous: false,
    email: 'owner@example.test', emailVerified: false };
  auth.currentUser = linked;
  reload.mockImplementationOnce(async user => { user.emailVerified = true; });
  getIdToken.mockResolvedValueOnce('synthetic-token-never-rendered');

  render(<AuthHarness />);
  act(() => onChange(linked));
  expect(screen.getByTestId('verified')).toHaveTextContent('no');

  await act(async () => window.dispatchEvent(new Event('focus')));

  expect(reload).toHaveBeenCalledWith(linked);
  expect(getIdToken).toHaveBeenCalledWith(linked, true);
  expect(screen.getByTestId('verified')).toHaveTextContent('yes');
  expect(screen.getByTestId('uid')).toHaveTextContent('same-registered-uid');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

test('verification refresh ignores an in-flight change of Firebase UID', async () => {
  const linked = { uid: 'initial-uid', isAnonymous: false,
    email: 'owner@example.test', emailVerified: false };
  auth.currentUser = linked;
  reload.mockImplementationOnce(async user => {
    auth.currentUser = { uid: 'different-uid', isAnonymous: false,
      email: 'other@example.test', emailVerified: false };
    user.emailVerified = true;
  });
  render(<AuthHarness />);
  act(() => onChange(linked));

  await act(async () => window.dispatchEvent(new Event('focus')));

  expect(getIdToken).not.toHaveBeenCalled();
  expect(screen.getByTestId('uid')).toHaveTextContent('initial-uid');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

test('automatic verification does nothing for anonymous guests and explicit signout', async () => {
  const guest = { uid: 'guest', isAnonymous: true, email: null, emailVerified: false };
  auth.currentUser = guest;
  const rendered = render(<AuthHarness />);
  act(() => onChange(guest));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(reload).not.toHaveBeenCalled();
  rendered.unmount();

  auth.currentUser = null;
  setExplicitlySignedOut();
  render(<AuthHarness />);
  act(() => onChange(null));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(reload).not.toHaveBeenCalled();
  expect(signInAnonymously).not.toHaveBeenCalled();
});

const owner = 'synthetic-owner';
function recoveryFixture() {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k,v) => map.set(k,v) };
  const recovery = createAccountDeletionRecovery({ storage });
  const begin = () => recovery.begin({ ownerUid: owner, currentUid: owner, confirmed: true });
  const accept = () => recovery.observeResponse({ ownerUid: owner, operation: 'intake',
    httpStatus: 202, body: { status: 'accepted' } });
  return { map, storage, recovery, begin, accept };
}
function RecoveryHarness({ recovery, capture, admission }) {
  const state = useAuth({ deletionRecovery: recovery, authAdmission: admission });
  capture.current = state;
  return <div>
    <span data-testid="blocked">{state.deletionRecoveryBlocked ? 'yes' : 'no'}</span>
    <span data-testid="recovery-uid">{state.user?.uid || 'none'}</span>
    <span data-testid="recovery-ready">{state.isAuthReady ? 'yes' : 'no'}</span>
  </div>;
}
function mountRecovery(recovery, admission) {
  const capture = {};
  const view = render(<RecoveryHarness recovery={recovery} capture={capture} admission={admission}/>);
  return { capture, view };
}
test.each(['unconfirmed', 'accepted', 'corrupt', 'unavailable'])(
  'AD6.6 %s recovery blocks automatic and explicit guest admission on mount', async phase => {
    const f = recoveryFixture();
    if (phase === 'unconfirmed' || phase === 'accepted') f.begin();
    if (phase === 'accepted') f.accept();
    if (phase === 'corrupt') f.map.set(ACCOUNT_DELETION_RECOVERY_KEY, 'broken');
    if (phase === 'unavailable') f.storage.getItem = () => { throw Error('storage unavailable'); };
    const { capture } = mountRecovery(f.recovery);
    act(() => onChange(null));
    expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
    expect(screen.getByTestId('recovery-ready')).toHaveTextContent('yes');
    expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
    await act(async () => { await expect(capture.current.startGuestSession()).rejects.toThrow('account-deletion-recovery-blocked'); });
    expect(signInAnonymously).not.toHaveBeenCalled();
  }
);
test('AD6.6 idle injected recovery preserves ordinary automatic guest flow', async () => {
  const f = recoveryFixture();
  signInAnonymously.mockResolvedValueOnce({ user: { uid: 'synthetic-new-guest', isAnonymous: true } });
  mountRecovery(f.recovery);
  act(() => onChange(null));
  await waitFor(() => expect(screen.getByTestId('recovery-uid')).toHaveTextContent('synthetic-new-guest'));
  expect(screen.getByTestId('blocked')).toHaveTextContent('no');
  expect(signInAnonymously).toHaveBeenCalledOnce();
});
test('AD6.6 same-tab explicit recheck latches before Auth null and preserves recovery/signout marker', async () => {
  const f = recoveryFixture();
  const { capture } = mountRecovery(f.recovery);
  act(() => onChange({ uid: owner }));
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent(owner);
  act(() => { f.begin(); f.accept(); setExplicitlySignedOut(); });
  act(() => capture.current.recheckDeletionRecovery());
  act(() => onChange(null));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
  expect(f.recovery.inspect(owner).status).toBe('accepted');
  expect(window.localStorage.getItem('reflect-explicitly-signed-out')).toBe('1');
  expect(signInAnonymously).not.toHaveBeenCalled();
});
test('AD6.6 storage notification seals mounted guard and removal cannot reopen it', async () => {
  const f = recoveryFixture();
  const { capture } = mountRecovery(f.recovery);
  act(() => onChange({ uid: owner }));
  act(() => { f.begin(); });
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_DELETION_RECOVERY_KEY })));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  f.map.delete(ACCOUNT_DELETION_RECOVERY_KEY);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
  act(() => onChange(null));
  await act(async () => { await expect(capture.current.startGuestSession()).rejects.toThrow('account-deletion-recovery-blocked'); });
  expect(signInAnonymously).not.toHaveBeenCalled();
});
test('AD6.6 late automatic guest result and Auth event are not published after recovery begins', async () => {
  const f = recoveryFixture();
  let resolve;
  signInAnonymously.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  mountRecovery(f.recovery);
  act(() => onChange(null));
  expect(signInAnonymously).toHaveBeenCalledOnce();
  act(() => { f.begin(); });
  const late = { uid: 'synthetic-late-guest', isAnonymous: true };
  auth.currentUser = late;
  await act(async () => { onChange(late); resolve({ user: late }); });
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
  expect(auth.currentUser).toBe(late);
  expect(signInAnonymously).toHaveBeenCalledOnce();
  expect(f.recovery.inspect(owner).status).toBe('unconfirmed');
});
test('AD6.6 late explicit guest result is rejected without automatic retry', async () => {
  const f = recoveryFixture();
  let resolve;
  signInAnonymously.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const { capture } = mountRecovery(f.recovery);
  setExplicitlySignedOut();
  act(() => onChange(null));
  let result;
  act(() => { result = capture.current.startGuestSession(); });
  const rejection = expect(result).rejects.toThrow('account-deletion-recovery-blocked');
  act(() => { f.begin(); });
  await act(async () => { resolve({ user: { uid: 'late-explicit', isAnonymous: true } }); await rejection; });
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
  expect(window.localStorage.getItem('reflect-explicitly-signed-out')).toBe('1');
  expect(signInAnonymously).toHaveBeenCalledOnce();
});
test('AD6.6 pending recovery ignores restored foreign identity, refreshUser and focus verification', async () => {
  const f = recoveryFixture(); f.begin();
  const { capture } = mountRecovery(f.recovery);
  const foreign = { uid: 'foreign', isAnonymous: false, email: 'synthetic@example.test', emailVerified: false };
  auth.currentUser = foreign;
  act(() => onChange(foreign));
  act(() => capture.current.refreshUser(foreign));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(reload).not.toHaveBeenCalled();
  expect(getIdToken).not.toHaveBeenCalled();
  expect(auth.currentUser).toBe(foreign);
});
test('AD6.6 in-flight verification cannot republish identity after recovery begins', async () => {
  const f = recoveryFixture();
  const { capture } = mountRecovery(f.recovery);
  const current = { uid: owner, isAnonymous: false, email: 'synthetic@example.test', emailVerified: false };
  auth.currentUser = current;
  let resolve;
  reload.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  act(() => onChange(current));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(reload).toHaveBeenCalledOnce();
  act(() => { f.begin(); });
  act(() => capture.current.recheckDeletionRecovery());
  current.emailVerified = true;
  await act(async () => resolve());
  expect(getIdToken).not.toHaveBeenCalled();
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
});
test('AD6.6 changing or removing injected capability does not reopen admission', async () => {
  const f = recoveryFixture();
  const { capture, view } = mountRecovery(f.recovery);
  view.rerender(<RecoveryHarness recovery={undefined} capture={capture}/>);
  act(() => onChange(null));
  await act(async () => { await expect(capture.current.startGuestSession()).rejects.toThrow('account-deletion-recovery-blocked'); });
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(signInAnonymously).not.toHaveBeenCalled();
});
test('AD6.6 malformed explicit capability fails closed', () => {
  mountRecovery(null);
  act(() => onChange(null));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(signInAnonymously).not.toHaveBeenCalled();
});


test('C1 queued automatic guest cannot dispatch after recovery starts',async()=>{
  const f=recoveryFixture();
  let release;
  const admission={recheck:()=>true,run:vi.fn(operation=>new Promise((resolve,reject)=>{
    release=()=>Promise.resolve().then(()=>operation(()=>{})).then(resolve,reject);
  }))};
  mountRecovery(f.recovery,admission);
  act(()=>onChange(null));
  expect(admission.run).toHaveBeenCalledOnce();
  expect(signInAnonymously).not.toHaveBeenCalled();
  act(() => { f.begin(); });
  await act(async()=>release());
  expect(signInAnonymously).not.toHaveBeenCalled();
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
});
test('C1 explicit guest uses admission and requires actual new principal',async()=>{
  const f=recoveryFixture();
  const admission={recheck:()=>true,run:vi.fn(operation=>operation(()=>{}))};
  const {capture}=mountRecovery(f.recovery,admission);
  setExplicitlySignedOut();
  act(()=>onChange(null));
  const guest={uid:'new-guest',isAnonymous:true};
  signInAnonymously.mockImplementationOnce(async()=>{auth.currentUser=guest;return {user:guest};});
  await act(async()=>{await capture.current.startGuestSession();});
  expect(admission.run).toHaveBeenCalledOnce();
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('new-guest');
});
test('C1 queued signed-out operation is blocked by durable recovery before dispatch',async()=>{
  const f=recoveryFixture(),sdk=vi.fn();
  let release;
  const admission={recheck:()=>true,run:vi.fn(operation=>new Promise((resolve,reject)=>{
    release=()=>Promise.resolve().then(()=>operation(()=>{})).then(resolve,reject);
  }))};
  const {capture}=mountRecovery(f.recovery,admission);
  let result;
  act(()=>{result=capture.current.runSignedOutAuth(sdk);});
  const rejected=expect(result).rejects.toThrow('account-deletion-recovery-blocked');
  act(() => { f.begin(); });
  await act(async()=>{await release();await rejected;});
  expect(sdk).not.toHaveBeenCalled();
});
test('C1 global admission rejects malformed capability instead of silently using legacy flow',()=>{
  const f=recoveryFixture();
  mountRecovery(f.recovery,null);
  act(()=>onChange(null));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(signInAnonymously).not.toHaveBeenCalled();
});
test('C1 verification recheck does not refresh token for a replaced same-UID principal',async()=>{
  const f=recoveryFixture();
  const admission={recheck:()=>true,run:vi.fn(operation=>operation(()=>{}))};
  const linked={uid:owner,isAnonymous:false,email:'qa@example.test',emailVerified:false};
  auth.currentUser=linked;
  reload.mockImplementationOnce(async()=>{linked.emailVerified=true;auth.currentUser={...linked};});
  mountRecovery(f.recovery,admission);
  act(()=>onChange(linked));
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(admission.run).toHaveBeenCalledOnce();
  expect(getIdToken).not.toHaveBeenCalled();
});


test('C1 same-tab durable intent quarantines Auth without manual recheck or storage event',()=>{
  const f=recoveryFixture();
  mountRecovery(f.recovery);
  act(()=>onChange({uid:owner}));
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent(owner);
  const other=createAccountDeletionRecovery({storage:f.storage});
  act(()=>other.begin({ownerUid:owner,currentUid:owner,confirmed:true}));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent('none');
  expect(signInAnonymously).not.toHaveBeenCalled();
});
test('C1 page restore rechecks durable state even when storage notification was missed',()=>{
  const f=recoveryFixture();
  mountRecovery(f.recovery);
  act(()=>onChange({uid:owner}));
  f.map.set(ACCOUNT_DELETION_RECOVERY_KEY,JSON.stringify({schemaVersion:1,uid:owner,phase:'unconfirmed'}));
  act(()=>window.dispatchEvent(new Event('pageshow')));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
  f.map.delete(ACCOUNT_DELETION_RECOVERY_KEY);
  act(()=>window.dispatchEvent(new Event('focus')));
  expect(screen.getByTestId('blocked')).toHaveTextContent('yes');
});
test('C1 unrelated storage event cannot forge durable quarantine',()=>{
  const f=recoveryFixture();
  mountRecovery(f.recovery);
  act(()=>onChange({uid:owner}));
  act(()=>window.dispatchEvent(new StorageEvent('storage',{key:'unrelated',newValue:'accepted'})));
  act(()=>window.dispatchEvent(new StorageEvent('storage',{key:ACCOUNT_DELETION_RECOVERY_KEY,newValue:'accepted'})));
  expect(screen.getByTestId('blocked')).toHaveTextContent('no');
  expect(screen.getByTestId('recovery-uid')).toHaveTextContent(owner);
});

// Actual hook + actual lifecycle/admission, synthetic SDK and serial lock model.
test('C1 fresh guest boot shares exclusive admission with actual lifecycle null observation',async()=>{
  const f=recoveryFixture();
  let tail=Promise.resolve();
  const locks={request(name,{mode,signal},callback){
    const operation=tail.then(()=>{
      if(signal.aborted)throw Error('synthetic-queued-aborted');
      return callback({name,mode});
    });
    tail=operation.catch(()=>{});
    return operation;
  }};
  const transport={start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()};
  const lifecycle=createDemoOwnerLifecycle({enabled:true,origin:'http://127.0.0.1:3100',
    auth,storage:f.storage,locks,transport,windowTarget:window,documentTarget:document});
  const guest={uid:'fresh-guest-integrated',isAnonymous:true};
  let observedGuest;
  signInAnonymously.mockImplementationOnce(async()=>{
    auth.currentUser=guest;
    onChange(guest);
    observedGuest=lifecycle.observe(guest);
    return {user:guest};
  });
  const capture={};
  const view=render(<React.StrictMode><RecoveryHarness recovery={lifecycle.recovery}
    capture={capture} admission={lifecycle.authAdmission}/></React.StrictMode>);
  try{
    await act(async()=>{
      onChange(null);
      await lifecycle.observe(null);
      if(observedGuest)await observedGuest;
    });
    await waitFor(()=>{
      expect(screen.getByTestId('recovery-uid')).toHaveTextContent(guest.uid);
      expect(lifecycle.getSnapshot().status).toBe('ready');
    });
    expect(lifecycle.getSnapshot().scope.isOpen(guest.uid)).toBe(true);
    expect(signInAnonymously).toHaveBeenCalledOnce();
    expect(screen.getByTestId('blocked')).toHaveTextContent('no');
    expect(transport.start).not.toHaveBeenCalled();
  }finally{view.unmount();await lifecycle.dispose();}
});
