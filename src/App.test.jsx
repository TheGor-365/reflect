import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getDoc, setDoc, runTransaction, arrayUnion } from 'firebase/firestore';
import { useAuth } from './hooks/useAuth';
import { useFirestore } from './hooks/useFirestore';
import App from './App';
import { createOwnerDeletionScope } from './security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from './security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from './security/accountDeletionRecovery.mjs';

const capability=vi.hoisted(()=>({auto:false}));
vi.mock('./api/sessionMemoryReplyService',()=>({
  get sessionMemoryReplyUiEnabled(){return capability.auto;}
}));
vi.mock('./firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(() => ({})),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  runTransaction: vi.fn(),
  arrayUnion: vi.fn(),
  serverTimestamp: vi.fn(()=>({kind:'serverTime'})),
  deleteField: vi.fn(()=>({kind:'deleteField'})),
  Timestamp: { now: vi.fn() }
}));
vi.mock('./hooks/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('./hooks/useFirestore', () => ({ useFirestore: vi.fn() }));
vi.mock('./components/layout/Sidebar', () => ({
  default: ({ changeTab, onOpenSessionLibrary }) => <nav aria-label="Test section nav">
    <button type="button" onClick={() => changeTab('aiSettings')}>AI Settings nav</button>
    <button type="button" onClick={() => changeTab('diary')}>Diary nav</button>
    <button type="button" onClick={() => changeTab('goals')}>Goals nav</button>
    <button type="button" onClick={() => changeTab('sessions')}>Sessions nav</button>
    <button type="button" onClick={onOpenSessionLibrary}>All sessions nav</button>
    <button type="button" onClick={() => changeTab('recommendations')}>Recommendations nav</button>
    <button type="button" onClick={() => changeTab('sessionSchema')}>Schema nav</button>
  </nav>
}));
vi.mock('./components/layout/Header', () => ({ default: () => null }));
vi.mock('./features/AISettings/AISettings', () => ({
  default: ({autoAvailable}) => <div data-testid="ai-settings-content" data-auto-available={String(autoAvailable)}>AI Settings</div>
}));
vi.mock('./features/Diary/Diary', () => ({
  default: ({onAppend,onRenameSession}) => <div data-testid="diary-content">Diary
    <button onClick={()=>onAppend({type:'note',id:'note1',data:{id:'note1'}})}>Test append</button>
    <button onClick={()=>onAppend({type:'goal',id:'goal1',data:{id:'goal1'}})}>Test goal reflection</button>
    <button onClick={()=>onRenameSession('session1','  Renamed  ').catch(()=>{})}>Test rename</button>
  </div>
}));
vi.mock('./features/Goals/Goals', () => ({
  default: ({ onOpenGoalReturn,onFeedback,onSetArchived }) => <>
    <button type="button" onClick={() => onOpenGoalReturn?.('linked-goal')}>
      Test direct return
    </button>
    <button type="button" onClick={()=>onFeedback({id:'goal1',text:'Synthetic',status:'completed'})}>Test feedback</button>
    <button type="button" onClick={()=>onSetArchived('goal1',true).catch(()=>{})}>Test archive goal</button>
  </>
}));
vi.mock('./features/Sessions/Sessions', () => ({
  default: ({ returnGoalIntent, currentSessionId,onSetArchived,libraryRequested }) =>
    <div data-testid="session-intent" data-library-requested={String(libraryRequested)}
      data-return-id={returnGoalIntent?.returnId || ''}>
      {currentSessionId}|{returnGoalIntent?.goalId || 'none'}
      <button type="button" onClick={()=>onSetArchived('session1',false).catch(()=>{})}>Test restore session</button>
    </div>
}));
vi.mock('./features/Recommendations/Recommendations', () => ({
  default: ({onSetArchived}) => <button type="button" onClick={()=>onSetArchived({
    sessionId:'session1',assistantMessageId:'a1',index:0
  },true).catch(()=>{})}>Test archive recommendation</button>
}));
vi.mock('./features/SessionSchema/SessionSchema', () => ({
  default: ({onOpenSource}) => <>
    <button onClick={()=>onOpenSource({kind:'return',sessionId:'saved-session',returnId:'saved-return'})}>Test saved return source</button>
    <button onClick={()=>onOpenSource({kind:'return',sessionId:'saved-session',returnId:'not-present'})}>Test stale return source</button>
  </>
}));
vi.mock('./components/common/Loader', () => ({
  default: () => <div data-testid="loading" />
}));
vi.mock('./components/modals/AccountAccess', () => ({
  default: ({ onAccountChanged, onContinue }) => <div>
    <button type="button" data-testid="welcome-link"
      onClick={() => onAccountChanged({
        uid: 'new-anon', email: 'demo@example.test',
        isAnonymous: false, emailVerified: false
      })}>Simulate unverified link</button>
    {onContinue && <button type="button" data-testid="welcome-continue"
      onClick={onContinue}>Continue to profile</button>}
  </div>
}));
vi.mock('./components/modals/ProfileModal', () => ({
  default: ({onSave}) => <div data-testid="profile-modal">Profile
    <button type="button" onClick={()=>onSave({name:'Synthetic profile'})}>Test profile save</button>
  </div>
}));
vi.mock('./components/modals/ContentModal', () => ({ default: () => null }));
vi.mock('./components/modals/ReflectionModal', () => ({
  default: ({onSave}) => <button onClick={()=>onSave('Synthetic addition').catch(()=>{})}>Test reflection save</button>
}));
vi.mock('./components/modals/ChecklistFeedbackModal', () => ({
  default: ({onSave}) => <button onClick={()=>onSave({rating:4,comment:'Synthetic feedback'}).catch(()=>{})}>Test feedback save</button>
}));

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  capability.auto=false;
  vi.clearAllMocks();
  setDoc.mockReset().mockResolvedValue(undefined);
  runTransaction.mockReset();
  arrayUnion.mockImplementation(value=>({union:value}));
  useAuth.mockReturnValue({ user: { uid: 'existing-account' }, isAuthReady: true, authError: null });
  useFirestore.mockReturnValue({ data: [], loading: false, error: null });
});

test('Firestore read errors must never trigger the new-profile modal', async () => {
  getDoc.mockRejectedValue({ code: 'permission-denied' });
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Ошибка чтения профиля');
  expect(screen.queryByTestId('profile-modal')).toBeNull();
});

test('missing profile opens onboarding only after confirmed not found', async () => {
  getDoc.mockResolvedValue({ exists: () => false });
  render(<App />);
  expect(await screen.findByTestId('profile-modal')).toBeTruthy();
});

test('existing profile loads without being overwritten or onboarding', async () => {
  getDoc.mockResolvedValue({
    exists: () => true,
    data: () => ({ name: 'Demo', age: 29 })
  });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId('diary-content')).toBeTruthy());
  expect(screen.queryByTestId('profile-modal')).toBeNull();
});

test('collection permission errors display an error rather than empty diary', async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ name: 'Demo' }) });
  useFirestore.mockReturnValue({
    data: [], loading: false, error: 'Не удалось загрузить данные'
  });
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить');
  expect(screen.queryByTestId('diary-content')).toBeNull();
});

test('auth failure is shown instead of a perpetual spinner', () => {
  useAuth.mockReturnValue({
    user: null, isAuthReady: true, authError: 'Ошибка авторизации'
  });
  render(<App />);
  expect(screen.getByRole('alert')).toHaveTextContent('Ошибка авторизации');
});

test('same-UID email link stays at verification step until explicit continue', async () => {
  const refreshUser = vi.fn();
  useAuth.mockReturnValue({
    user: { uid: 'new-anon', isAnonymous: true },
    isAuthReady: true, authError: null, refreshUser
  });
  getDoc.mockResolvedValue({ exists: () => false });
  render(<App />);
  fireEvent.click(await screen.findByTestId('welcome-link'));
  expect(screen.queryByTestId('profile-modal')).toBeNull();
  expect(screen.getByTestId('welcome-continue')).toBeInTheDocument();
  expect(refreshUser).toHaveBeenCalledWith(
    expect.objectContaining({ uid: 'new-anon', isAnonymous: false, emailVerified: false })
  );
  fireEvent.click(screen.getByTestId('welcome-continue'));
  expect(await screen.findByTestId('profile-modal')).toBeInTheDocument();
});

test('selected AI Settings section survives application remount without losing campaign URL', async () => {
  window.history.replaceState(null, '', '/utm_source=chatgpt.com?utm_medium=qa');
  getDoc.mockResolvedValue({
    exists: () => true,
    data: () => ({ name: 'Demo' })
  });

  const first = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'AI Settings nav' }));
  expect(await screen.findByTestId('ai-settings-content')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/utm_source=chatgpt.com');
  expect(window.location.search).toContain('utm_medium=qa');
  expect(window.location.search).toContain('view=aiSettings');

  first.unmount();
  render(<App />);
  expect(await screen.findByTestId('ai-settings-content')).toBeInTheDocument();
});

test('browser back navigation restores diary after visiting AI Settings', async () => {
  getDoc.mockResolvedValue({
    exists: () => true,
    data: () => ({ name: 'Demo' })
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'AI Settings nav' }));
  expect(await screen.findByTestId('ai-settings-content')).toBeInTheDocument();

  window.history.replaceState(null, '', '/');
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  expect(await screen.findByTestId('diary-content')).toBeInTheDocument();
});

test('M7b: direct goal return opens only an owner-loaded accepted source session', async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ name: 'Demo' }) });
  useFirestore.mockImplementation(kind => ({
    data: kind === 'sessions' ? [{
      id: 'saved-session', recommendationDecisions: {
        'r-assistant-0': {
          status: 'accepted', goalId: 'linked-goal', assistantMessageId: 'assistant'
        }
      }
    }] : kind === 'goals' ? [{
      id: 'linked-goal', sessionId: 'saved-session',
      sourceRecommendationKey: 'r-assistant-0',
      sourceAssistantMessageId: 'assistant',
      sourceType: 'user-accepted-ai-recommendation'
    }] : [],
    loading: false, error: null
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Goals nav' }));
  fireEvent.click(screen.getByRole('button', { name: 'Test direct return' }));
  expect(await screen.findByTestId('session-intent')).toHaveTextContent(
    'saved-session|linked-goal');
  expect(window.location.search).not.toContain('linked-goal');
});

test('M7b: forged source decision cannot switch sessions or expose a goal ID', async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ name: 'Demo' }) });
  useFirestore.mockImplementation(kind => ({
    data: kind === 'sessions' ? [{
      id: 'saved-session', recommendationDecisions: {
        'r-assistant-0': {
          status: 'accepted', goalId: 'another-goal', assistantMessageId: 'assistant'
        }
      }
    }] : kind === 'goals' ? [{
      id: 'linked-goal', sessionId: 'saved-session',
      sourceRecommendationKey: 'r-assistant-0',
      sourceAssistantMessageId: 'assistant',
      sourceType: 'user-accepted-ai-recommendation'
    }] : [],
    loading: false, error: null
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Goals nav' }));
  fireEvent.click(screen.getByRole('button', { name: 'Test direct return' }));
  expect(screen.queryByTestId('session-intent')).not.toBeInTheDocument();
});

test.each(['session','goal'])(
  'R9.2.4C-C direct goal return ignores archived %s while preserving source records',
  async archivedKind => {
    getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Owner'})});
    const archivedAt={seconds:1790000000};
    const activeSession={id:'saved-session',recommendationDecisions:{
      'r-assistant-0':{status:'accepted',goalId:'linked-goal',assistantMessageId:'assistant'}
    }};
    const activeGoal={id:'linked-goal',sessionId:'saved-session',
      sourceRecommendationKey:'r-assistant-0',sourceAssistantMessageId:'assistant',
      sourceType:'user-accepted-ai-recommendation'};
    useFirestore.mockImplementation(kind=>({
      data:kind==='sessions'?[{...activeSession,...(archivedKind==='session'?{archivedAt}:{})}]
        :kind==='goals'?[{...activeGoal,...(archivedKind==='goal'?{archivedAt}:{})}]:[],
      loading:false,error:null
    }));
    render(<App/>);
    fireEvent.click(await screen.findByRole('button',{name:'Goals nav'}));
    fireEvent.click(screen.getByRole('button',{name:'Test direct return'}));
    expect(screen.queryByTestId('session-intent')).not.toBeInTheDocument();
    expect(window.location.search).not.toContain('linked-goal');
  }
);

test('AD6.5b.2 explicit scope unmounts owner workspace and retains Auth hook outside it', async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ name: 'Synthetic' }) });
  const scope = createOwnerDeletionScope('existing-account');
  const view = render(<App ownerDeletionScope={scope}/>);
  await screen.findByTestId('diary-content');
  await act(async () => { await scope.sealAndDrain('existing-account'); });
  expect(screen.queryByTestId('diary-content')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  const reads = getDoc.mock.calls.length;
  view.rerender(<App ownerDeletionScope={scope}/>);
  expect(getDoc).toHaveBeenCalledTimes(reads);
  expect(useAuth).toHaveBeenCalled();
  expect(screen.queryByTestId('profile-modal')).toBeNull();
});
test('AD6.5b.2 mismatched or explicitly invalid scope never loads owner workspace', () => {
  const scope = createOwnerDeletionScope('foreign-owner');
  const view = render(<App ownerDeletionScope={scope}/>);
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(useFirestore).not.toHaveBeenCalled();
  expect(getDoc).not.toHaveBeenCalled();
  view.rerender(<App ownerDeletionScope={null}/>);
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(useFirestore).not.toHaveBeenCalled();
});

test('AD6.6 recovery-blocked Auth gate renders no guest or owner workspace', () => {
  const recovery = { inspect: vi.fn() };
  useAuth.mockReturnValue({ user: null, isAuthReady: true, signedOut: true,
    deletionRecoveryBlocked: true, startGuestSession: vi.fn() });
  render(<App deletionRecovery={recovery}/>);
  expect(useAuth).toHaveBeenCalledWith({ deletionRecovery: recovery });
  expect(screen.getByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(screen.queryByTestId('welcome-link')).toBeNull();
  expect(screen.queryByTestId('diary-content')).toBeNull();
  expect(useFirestore).not.toHaveBeenCalled();
  expect(getDoc).not.toHaveBeenCalled();
});

// Real coordinator, deterministic injected LockManager callback. Native
// browser/remote SDK drain is not established by this component test.
function writerFixture(waiting = Promise.resolve()) {
  const uid = 'existing-account';
  const scope = createOwnerDeletionScope(uid);
  const rows = new Map();
  const storage = {getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const recovery = createAccountDeletionRecovery({storage});
  let held = false;
  const locks = {request:vi.fn(async(name,{mode,signal},callback)=>{
    expect(mode).toBe('shared');
    await waiting;
    if (signal.aborted) throw Error('queued-aborted');
    held = true;
    try { return await callback({name,mode}); }
    finally { held = false; }
  })};
  const admission = createDemoOwnerAdmission({enabled:true,origin:'http://127.0.0.1:18081',
    ownerUid:uid,auth:{currentUser:{uid}},storage,locks,scope,
    transport:{start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()},waitMs:3000});
  return {uid,scope,admission,recovery,locks,held:()=>held,
    intent:()=>recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true})};
}

test('AD6.5c.3 profile retains default save behavior and merge semantics', async () => {
  getDoc.mockResolvedValue({exists:()=>false});
  render(<App/>);
  fireEvent.click(await screen.findByRole('button',{name:'Test profile save'}));
  expect(await screen.findByTestId('diary-content')).toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledExactlyOnceWith(expect.anything(),{name:'Synthetic profile'},{merge:true});
});
test('AD6.5c.3 profile holds shared admission until actual write settles', async () => {
  const tab = writerFixture();
  let resolve;
  setDoc.mockImplementationOnce(()=>{expect(tab.held()).toBe(true);return new Promise(r=>{resolve=r;});});
  getDoc.mockResolvedValue({exists:()=>false});
  render(<App ownerDeletionScope={tab.admission.workspaceScope}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Test profile save'}));
  await waitFor(()=>expect(setDoc).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  expect(screen.getByTestId('profile-modal')).toBeInTheDocument();
  await act(async()=>resolve());
  expect(await screen.findByTestId('diary-content')).toBeInTheDocument();
  expect(tab.held()).toBe(false);
});
test('AD6.5c.3 queued profile write is denied after recovery intent', async () => {
  let release;
  const tab = writerFixture(new Promise(r=>{release=r;}));
  getDoc.mockResolvedValue({exists:()=>false});
  render(<App ownerDeletionScope={tab.admission.workspaceScope}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Test profile save'}));
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  expect(setDoc).not.toHaveBeenCalled();
  tab.intent();
  await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(setDoc).not.toHaveBeenCalled();
});

function transactionWorkspace(tab) {
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Synthetic'})});
  useFirestore.mockImplementation(kind=>({data:kind==='sessions'?[{id:'session1'}]:[],loading:false,error:null}));
  return render(<App ownerDeletionScope={tab?.admission.workspaceScope}/>);
}
test.each([['Test append','entries'],['Test goal reflection','reflections']])(
  'C1 %s retains array update under shared admission', async (button,field) => {
    const tab=writerFixture();
    const tx={get:vi.fn(async()=>({exists:()=>true,data:()=>({})})),update:vi.fn()};
    let finish;
    const settlement=new Promise(r=>{finish=r;});
    runTransaction.mockImplementationOnce(async(_db,cb)=>{
      expect(tab.held()).toBe(true); await cb(tx); await settlement;
    });
    transactionWorkspace(tab);
    fireEvent.click(await screen.findByRole('button',{name:button}));
    fireEvent.click(screen.getByRole('button',{name:'Test reflection save'}));
    await waitFor(()=>expect(tx.update).toHaveBeenCalledOnce());
    expect(tx.update.mock.calls[0][1]).toEqual({[field]:{union:expect.objectContaining({text:'Synthetic addition'})}});
    expect(tab.held()).toBe(true);
    await act(async()=>finish());
    await waitFor(()=>expect(screen.queryByRole('button',{name:'Test reflection save'})).toBeNull());
    expect(tab.held()).toBe(false);
});
test('C1 queued append denied before transaction after recovery intent',async()=>{
  let release; const tab=writerFixture(new Promise(r=>{release=r;}));
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Test append'}));
  fireEvent.click(screen.getByRole('button',{name:'Test reflection save'}));
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent(); await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(runTransaction).not.toHaveBeenCalled();
});
test('C1 rename holds admission across transaction retries and changes only title',async()=>{
  const tab=writerFixture();
  const tx={get:vi.fn(async()=>({exists:()=>true,data:()=>({})})),update:vi.fn()};
  runTransaction.mockImplementationOnce(async(_db,cb)=>{
    expect(tab.held()).toBe(true); await cb(tx); expect(tab.held()).toBe(true); await cb(tx);
  });
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Test rename'}));
  await waitFor(()=>expect(tx.update).toHaveBeenCalledTimes(2));
  expect(tx.update.mock.calls[1][1]).toEqual({title:'Renamed',titleSource:'user'});
  expect(tab.locks.request).toHaveBeenCalledOnce();
});
test('C1 rename rechecks recovery after transaction read before mutation',async()=>{
  const tab=writerFixture();
  let release; const pending=new Promise(r=>{release=r;});
  const tx={get:vi.fn(()=>pending),update:vi.fn()};
  runTransaction.mockImplementationOnce(async(_db,cb)=>cb(tx));
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Test rename'}));
  await waitFor(()=>expect(tx.get).toHaveBeenCalledOnce());
  tab.intent(); await act(async()=>release({exists:()=>true,data:()=>({})}));
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(tx.update).not.toHaveBeenCalled();
});

test('C1 feedback saves only completed goal under shared admission',async()=>{
  const tab=writerFixture();
  let finish;const settlement=new Promise(r=>{finish=r;});
  const tx={get:vi.fn(async()=>({exists:()=>true,data:()=>({status:'completed',completed:true})})),update:vi.fn()};
  runTransaction.mockImplementationOnce(async(_db,cb)=>{expect(tab.held()).toBe(true);await cb(tx);await settlement;});
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Goals nav'}));
  fireEvent.click(await screen.findByRole('button',{name:'Test feedback'}));
  fireEvent.click(screen.getByRole('button',{name:'Test feedback save'}));
  await waitFor(()=>expect(tx.update).toHaveBeenCalledOnce());
  expect(tx.update.mock.calls[0][1].checklistFeedback).toMatchObject({rating:4,comment:'Synthetic feedback'});
  expect(tab.held()).toBe(true);
  await act(async()=>finish());
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Test feedback save'})).toBeNull());
});
test('C1 queued goal feedback cannot dispatch after recovery intent',async()=>{
  let release;const tab=writerFixture(new Promise(r=>{release=r;}));
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Goals nav'}));
  fireEvent.click(await screen.findByRole('button',{name:'Test feedback'}));
  fireEvent.click(screen.getByRole('button',{name:'Test feedback save'}));
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(runTransaction).not.toHaveBeenCalled();
});

const archiveRecommendationSource={
  chatHistory:[{id:'u1',role:'user',content:'Synthetic'},
    {id:'a1',role:'assistant',interaction:{version:'reflect.interaction.v1',
      recommendationCandidates:[{title:'Action',rationale:'Reason',sourceRefs:['current-message']}]}}],
  recommendationDecisions:{'r-a1-0':{status:'accepted',goalId:'goal1'}}
};
test.each([
  ['Goals nav','Test archive goal',{status:'completed'}, {archivedAt:{kind:'serverTime'}}],
  ['Sessions nav','Test restore session',{archivedAt:{seconds:42}}, {archivedAt:{kind:'deleteField'}}],
  ['Recommendations nav','Test archive recommendation',archiveRecommendationSource,
    {recommendationDecisions:{'r-a1-0':{status:'accepted',goalId:'goal1',archivedAt:{kind:'serverTime'}}}}]
])('C1 %s archive callback holds admission through settlement and preserves patch',async(nav,button,record,patch)=>{
  const tab=writerFixture();let finish;
  const settlement=new Promise(r=>{finish=r;});
  const tx={get:vi.fn(async()=>({exists:()=>true,data:()=>record})),update:vi.fn()};
  runTransaction.mockImplementationOnce(async(_db,cb)=>{
    expect(tab.held()).toBe(true);const result=await cb(tx);await settlement;return result;
  });
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:nav}));
  fireEvent.click(await screen.findByRole('button',{name:button}));
  await waitFor(()=>expect(tx.update).toHaveBeenCalledOnce());
  expect(tx.update.mock.calls[0][1]).toEqual(patch);
  expect(tab.held()).toBe(true);
  await act(async()=>finish());
  expect(tab.held()).toBe(false);
  expect(tab.locks.request).toHaveBeenCalledOnce();
});
test('C1 queued archive cannot dispatch after recovery intent',async()=>{
  let release;const tab=writerFixture(new Promise(r=>{release=r;}));
  transactionWorkspace(tab);
  fireEvent.click(await screen.findByRole('button',{name:'Goals nav'}));
  fireEvent.click(await screen.findByRole('button',{name:'Test archive goal'}));
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(runTransaction).not.toHaveBeenCalled();
});


test('S5 explicit All sessions opens library rather than implicitly restoring latest thread', async () => {
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Demo'})});
  useFirestore.mockImplementation(name=>({data:name==='sessions'?[{id:'saved',title:'Saved synthetic'}]:[],loading:false,error:null}));
  render(<App />);
  fireEvent.click(await screen.findByRole('button',{name:'All sessions nav'}));
  expect(await screen.findByTestId('session-intent')).toHaveAttribute('data-library-requested','true');
  expect(screen.getByTestId('session-intent')).not.toHaveTextContent('saved|');
  fireEvent.click(screen.getByRole('button',{name:'Sessions nav'}));
  await waitFor(()=>expect(screen.getByTestId('session-intent')).toHaveTextContent('saved|'));
  expect(screen.getByTestId('session-intent')).toHaveAttribute('data-library-requested','false');
});

test('S5 explicit library remains open when owner session snapshot arrives later', async () => {
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Demo'})});
  let rows=[];
  useFirestore.mockImplementation(name=>({data:name==='sessions'?rows:[],loading:false,error:null}));
  const view=render(<App />);
  fireEvent.click(await screen.findByRole('button',{name:'All sessions nav'}));
  expect(await screen.findByTestId('session-intent')).toHaveAttribute('data-library-requested','true');
  rows=[{id:'late-saved',title:'Late synthetic'}];
  view.rerender(<App />);
  await waitFor(()=>expect(screen.getByTestId('session-intent')).toHaveAttribute('data-library-requested','true'));
  expect(screen.getByTestId('session-intent')).not.toHaveTextContent('late-saved|');
});

test('S5 direct reload of sessions still restores latest saved conversation', async () => {
  window.history.replaceState(null,'','/?view=sessions');
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Demo'})});
  useFirestore.mockImplementation(name=>({data:name==='sessions'?[{id:'saved',title:'Saved synthetic'}]:[],loading:false,error:null}));
  render(<App />);
  await waitFor(()=>expect(screen.getByTestId('session-intent')).toHaveTextContent('saved|'));
  expect(screen.getByTestId('session-intent')).toHaveAttribute('data-library-requested','false');
});

for(const enabled of [false,true]){
 test('A6 App forwards the supported account Auto capability '+enabled,async()=>{
  capability.auto=enabled;
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Demo'})});
  render(<App/>);
  fireEvent.click(await screen.findByRole('button',{name:'AI Settings nav'}));
  expect(await screen.findByTestId('ai-settings-content')).toHaveAttribute('data-auto-available',String(enabled));
 });
}

test('historical return navigation binds an exact owner-loaded observation and rejects a stale ID',async()=>{
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Demo'})});
  useFirestore.mockImplementation(kind=>({
    data:kind==='sessions'?[{id:'saved-session',returnCheckIns:[
      {id:'saved-return',type:'return-check-in',author:'user',text:'Сохранённая запись'}
    ]}]:[],loading:false,error:null
  }));
  render(<App/>);
  fireEvent.click(await screen.findByRole('button',{name:'Schema nav'}));
  fireEvent.click(screen.getByRole('button',{name:'Test saved return source'}));
  expect(await screen.findByTestId('session-intent')).toHaveAttribute('data-return-id','saved-return');
  expect(window.location.search).not.toContain('saved-return');
  fireEvent.click(screen.getByRole('button',{name:'Schema nav'}));
  fireEvent.click(screen.getByRole('button',{name:'Test stale return source'}));
  expect(await screen.findByTestId('session-intent')).toHaveAttribute('data-return-id','');
  expect(runTransaction).not.toHaveBeenCalled();
});
