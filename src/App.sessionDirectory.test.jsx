import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getDoc } from 'firebase/firestore';
import { useAuth } from './hooks/useAuth';
import { useFirestore } from './hooks/useFirestore';
import App from './App';

const f = vi.hoisted(() => ({ create: vi.fn(), append: vi.fn(), ai: vi.fn(), remove: vi.fn(), draftOpen: vi.fn(), draftExists: vi.fn(), draftDiscard: vi.fn() }));
vi.mock('./firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(() => ({})), getDoc: vi.fn(), setDoc: vi.fn(), updateDoc: vi.fn(),
  runTransaction: vi.fn(), arrayUnion: vi.fn(), serverTimestamp: vi.fn(), deleteField: vi.fn(),
  Timestamp: { now: vi.fn(() => ({seconds: 1})) }
}));
vi.mock('./hooks/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('./hooks/useFirestore', () => ({ useFirestore: vi.fn() }));
vi.mock('./features/Sessions/sessionPersistence', () => ({ createDurableSession: f.create, appendDurableTurn: f.append }));
vi.mock('./features/Sessions/sessionDeletion', () => ({ deleteOwnerSession: f.remove }));
vi.mock('./api/reflectRailwayService', () => ({ railwayAiRecoveryEnabled: false, readRailwayTurnStatus: vi.fn() }));
vi.mock('./api/sessionMemoryReplyService', () => ({ sessionMemoryReplyUiEnabled: false }));
vi.mock('./api/reflectAssistantService', () => ({ AI_SESSION_ENABLED: true, getAnalysisFromAI: f.ai }));
vi.mock('./components/layout/Sidebar', () => ({ default: ({handleNewSession}) =>
  <button onClick={handleNewSession}>Test new session</button> }));
vi.mock('./components/layout/Header', () => ({default: () => null}));
vi.mock('./components/layout/MobileDock', () => ({default: () => null}));
vi.mock('./features/Diary/Diary', () => ({default: () => <p>Test diary</p>}));
vi.mock('./components/common/Loader', () => ({default: () => <p role="status">Test directory loading</p>}));
vi.mock('./security/protectedDraft', () => ({openProtectedDraft:f.draftOpen, protectedDraftExists:f.draftExists, discardProtectedDraft:f.draftDiscard}));
vi.mock('./hooks/useEntrySave', () => ({useEntrySave: () => ({status:'idle', save:vi.fn(), clearFeedback:vi.fn()})}));

const owner = 'synthetic-owner';
const ready = data => ({data, loading:false, error:null});
const refresh = {data:[], loading:true, error:null, directoryRefreshing:true};
let directory;
function deferred() { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; }
function transition(view, state) { directory=state; view.rerender(<App/>); }
function compose(text) {
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}), {target:{value:text}});
  fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
}
async function start() {
  const view=render(<App/>);
  fireEvent.click(await screen.findByRole('button',{name:'Test new session'}));
  return view;
}
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_DIRECTORY','true');
  window.history.replaceState(null,'','/');
  directory=ready([]);
  getDoc.mockResolvedValue({exists:()=>true,data:()=>({name:'Synthetic'})});
  useAuth.mockReturnValue({user:{uid:owner},isAuthReady:true});
  useFirestore.mockImplementation(kind => kind==='sessions'?directory:ready([]));
  f.append.mockResolvedValue('disposable-session');
  f.ai.mockResolvedValue({response:'Synthetic reply'});
});
afterEach(()=>vi.unstubAllEnvs());

test('protected directory refresh cannot discard an unacknowledged first turn or issue an AI call', async () => {
  const write=deferred(); f.create.mockReturnValue(write.promise);
  const view=await start(); compose('Synthetic first turn');
  await waitFor(()=>expect(f.create).toHaveBeenCalledOnce());
  transition(view,refresh);
  expect(screen.getByText('Test directory loading')).toBeInTheDocument();
  expect(view.container.querySelector('textarea')).toBeNull();
  expect(view.container.innerHTML).not.toContain('Synthetic first turn');
  await act(async()=>write.reject(Error('write rejected')));
  expect(f.ai).not.toHaveBeenCalled();
  transition(view,ready([]));
  expect(screen.getByRole('textbox',{name:'Сообщение для сеанса'})).toHaveValue('Synthetic first turn');
  expect(screen.getByRole('alert')).toHaveTextContent('Grok не вызывался');
});

test('protected directory refresh preserves single in-flight send and deletion disposition', async () => {
  const write=deferred(), reply=deferred();
  f.create.mockReturnValue(write.promise); f.ai.mockReturnValue(reply.promise);
  const view=await start(); compose('Synthetic first turn');
  await waitFor(()=>expect(f.create).toHaveBeenCalledOnce());
  const userTurn=f.create.mock.calls[0][1];
  transition(view,refresh);
  await act(async()=>write.resolve({id:'disposable-session',title:'Disposable session'}));
  await waitFor(()=>expect(f.ai).toHaveBeenCalledOnce());
  const saved={id:'disposable-session',title:'Disposable session',chatHistory:[userTurn],recommendations:[],exercises:[]};
  transition(view,ready([saved]));
  expect(screen.getByText('Synthetic first turn')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Отправить сообщение'})).toBeDisabled();
  await act(async()=>reply.resolve({response:'Synthetic reply'}));
  await waitFor(()=>expect(f.append).toHaveBeenCalledOnce());
  expect(f.ai).toHaveBeenCalledOnce();
  const answer=f.append.mock.calls[0][2];
  transition(view,ready([{...saved,chatHistory:[userTurn,answer]}]));
  const deletion=deferred(); f.remove.mockReturnValue(deletion.promise);
  fireEvent.click(screen.getByRole('button',{name:'Инструменты сеанса'}));
  fireEvent.click(screen.getByRole('menuitem',{name:'Удалить сеанс'}));
  fireEvent.click(screen.getByRole('button',{name:'Удалить сеанс'}));
  await waitFor(()=>expect(f.remove).toHaveBeenCalledExactlyOnceWith(owner,'disposable-session'));
  transition(view,refresh);
  expect(screen.queryByText('Synthetic first turn')).toBeNull();
  await act(async()=>deletion.resolve({status:'revoked',retentionStatus:'pending',derivedDataStatus:'fenced-unverified',providerSettlement:'unverified'}));
  transition(view,ready([]));
  expect(screen.getByRole('status',{name:'Результат удаления сеанса'})).toBeInTheDocument();
  expect(screen.getByText(/Очередь очистки ожидает обработки/)).toBeInTheDocument();
  expect(screen.queryByText('Synthetic first turn')).toBeNull();
  expect(f.ai).toHaveBeenCalledOnce();
});

test('terminal directory failure blocks the obsolete writer and reveals no private data',async()=>{
  const write=deferred();f.create.mockReturnValue(write.promise);
  const view=await start();compose('Synthetic private text');
  await waitFor(()=>expect(f.create).toHaveBeenCalledOnce());
  transition(view,refresh);
  transition(view,{data:[],loading:false,error:'Не удалось загрузить данные'});
  expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить');
  expect(screen.queryByText('Synthetic private text')).toBeNull();
  await act(async()=>write.resolve({id:'disposable-session',title:'Disposable'}));
  expect(f.ai).not.toHaveBeenCalled();
  transition(view,ready([]));
  expect(screen.queryByText('Synthetic private text')).toBeNull();
});

test('a fresh directory exclusion cannot resurrect an acknowledged opening session',async()=>{
  f.create.mockResolvedValue({id:'disposable-session',title:'Disposable'});
  const reply=deferred();f.ai.mockReturnValue(reply.promise);
  const view=await start();compose('Excluded synthetic turn');
  await waitFor(()=>expect(f.ai).toHaveBeenCalledOnce());
  const turn=f.create.mock.calls[0][1];
  transition(view,ready([{id:'disposable-session',title:'Disposable',chatHistory:[turn]}]));
  expect(screen.getByText('Excluded synthetic turn')).toBeInTheDocument();
  transition(view,refresh);
  transition(view,ready([]));
  expect(screen.queryByText('Excluded synthetic turn')).toBeNull();
  expect(screen.queryByRole('textbox',{name:'Сообщение для сеанса'})).toBeNull();
  // The mocked in-flight request was already sent; there must be no retry.
  await act(async()=>reply.reject(Error('ambiguous')));
  expect(f.ai).toHaveBeenCalledOnce();
  expect(f.append).not.toHaveBeenCalled();
});

test('encrypted draft controller survives a pending revision and clears only after acknowledgement',async()=>{
  const draft={recovered:null,write:vi.fn().mockResolvedValue(undefined),discard:vi.fn()};
  f.draftOpen.mockResolvedValue(draft);f.draftExists.mockReturnValue(false);
  const write=deferred();f.create.mockReturnValue(write.promise);
  const view=await start();
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Synthetic encrypted draft'}});
  fireEvent.click(screen.getByLabelText('Настройки защищённого черновика'));
  fireEvent.click(screen.getByRole('button',{name:'Защитить текст на устройстве'}));
  fireEvent.change(screen.getByPlaceholderText('Минимум 12 символов'),{target:{value:'synthetic-passphrase'}});
  fireEvent.click(screen.getByRole('button',{name:'Включить'}));
  await waitFor(()=>expect(draft.write).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
  await waitFor(()=>expect(f.create).toHaveBeenCalledOnce());
  transition(view,refresh);
  expect(screen.queryByLabelText('Защищённый локальный черновик')).toBeNull();
  expect(draft.discard).not.toHaveBeenCalled();
  await act(async()=>write.resolve({id:'disposable-session',title:'Disposable'}));
  await waitFor(()=>expect(draft.discard).toHaveBeenCalledOnce());
  expect(f.ai).toHaveBeenCalledOnce();
  expect(f.draftDiscard).not.toHaveBeenCalled();
});

test('owner switch during suspended write cannot inherit the draft or dispatch the old turn',async()=>{
  const write=deferred();f.create.mockReturnValue(write.promise);
  const view=await start();compose('Old owner synthetic draft');
  await waitFor(()=>expect(f.create).toHaveBeenCalledOnce());
  transition(view,refresh);
  useAuth.mockReturnValue({user:{uid:'different-owner'},isAuthReady:true});
  transition(view,ready([]));
  await act(async()=>write.resolve({id:'disposable-session',title:'Old owner session'}));
  expect(f.ai).not.toHaveBeenCalled();
  expect(view.container.innerHTML).not.toContain('Old owner synthetic draft');
  fireEvent.click(await screen.findByRole('button',{name:'Test new session'}));
  expect(screen.getByRole('textbox',{name:'Сообщение для сеанса'})).toHaveValue('');
});
