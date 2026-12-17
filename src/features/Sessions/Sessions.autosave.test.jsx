import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Sessions from './Sessions';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';

const mocks = vi.hoisted(() => ({
  create: vi.fn(), append: vi.fn(), ai: vi.fn(), saveDiary: vi.fn(),
  clearFeedback: vi.fn()
}));
// This suite verifies local session persistence/reply behavior, not signed
// Railway recovery. Transport authorization is exercised in dedicated tests.
vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiRecoveryEnabled: false,
  readRailwayTurnStatus: vi.fn()
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('./sessionPersistence', () => ({
  createDurableSession: mocks.create,
  appendDurableTurn: mocks.append
}));
vi.mock('../../api/reflectAssistantService', () => ({
  AI_SESSION_ENABLED: true, getAnalysisFromAI: mocks.ai
}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle', save: mocks.saveDiary, clearFeedback: mocks.clearFeedback
  })
}));

function TestWorkspace() {
  const [currentSessionId, setCurrentSessionId] = useState('new');
  return <Sessions sessions={[]} profile={{ name: 'Eric' }}
    userId="synthetic-eric" currentSessionId={currentSessionId}
    setCurrentSessionId={setCurrentSessionId} onStartNewSession={() => setCurrentSessionId('new')} />;
}
function send(text = 'Хочу разобраться с проектом') {
  fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }), {
    target: { value: text }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ id: 'session-abc', title: 'Сеанс' });
  mocks.append.mockResolvedValue('session-abc');
  mocks.ai.mockResolvedValue({ response: 'Сначала уточним конкретный критерий.' });
});

test('writes the user turn before invoking the paid provider; then auto-appends assistant', async () => {
  const events = [];
  mocks.create.mockImplementation(async (_uid, turn) => {
    events.push('persist-user');
    expect(turn.role).toBe('user');
    return { id: 'session-abc', title: 'Сеанс' };
  });
  mocks.ai.mockImplementation(async () => {
    events.push('provider');
    return { response: 'Один следующий шаг.' };
  });
  mocks.append.mockImplementation(async (_uid, _sid, turn) => {
    events.push('persist-' + turn.role);
  });
  render(<TestWorkspace />);
  send();
  await waitFor(() => expect(mocks.append).toHaveBeenCalledOnce());
  expect(events).toEqual(['persist-user', 'provider', 'persist-assistant']);
  expect(mocks.append.mock.calls[0][2].content).toBe('Один следующий шаг.');
  expect(screen.getByText('Один следующий шаг.')).toBeInTheDocument();
  expect(screen.queryByText('Ответ AI пока не сохранён в Firebase.')).not.toBeInTheDocument();
});

test('a failed initial write never calls Grok and leaves typed text intact', async () => {
  mocks.create.mockRejectedValueOnce(Error('network'));
  render(<TestWorkspace />);
  send();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Grok не вызывался'));
  expect(mocks.ai).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }))
    .toHaveValue('Хочу разобраться с проектом');
});

test('a failed assistant write is recoverable without an extra billable request', async () => {
  mocks.append.mockRejectedValueOnce(Error('network'));
  render(<TestWorkspace />);
  send();
  await waitFor(() => expect(screen.getByRole('button', {
    name: 'Повторить только сохранение'
  })).toBeInTheDocument());
  expect(mocks.ai).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить только сохранение' }));
  await waitFor(() => expect(mocks.append).toHaveBeenCalledTimes(2));
  expect(mocks.ai).toHaveBeenCalledOnce();
  expect(mocks.append.mock.calls[0][2].id).toEqual(mocks.append.mock.calls[1][2].id);
});


test('R139 B3 prepares a new clarification without replacing typed draft or sending', () => {
  const session = {
    id: 'session-r139', title: 'Тест уточнения',
    chatHistory: [
      { id: 'user-r139', role: 'user', content: 'Планирую показать прототип' },
      { id: 'assistant-r139', role: 'assistant', content: 'Нужно уточнение',
        interaction: {
          version: 'reflect.interaction.v1', stage: 'clarify',
          clarifyingQuestion: 'Какой срок допустим?', unknowns: ['Срок'],
          insights: [], recommendationCandidates: [{
            title: 'Проверить прототип', rationale: 'Проверка результата',
            sourceRefs: ['current-message']
          }]
        }
      }
    ]
  };
  render(<Sessions sessions={[session]} profile={{ name: 'Eric' }}
    userId="synthetic-eric" currentSessionId={session.id}
    setCurrentSessionId={vi.fn()} onStartNewSession={vi.fn()}/>);
  const composer = screen.getByRole('textbox', { name: 'Сообщение для сеанса' });
  fireEvent.change(composer, { target: { value: 'Мой существующий черновик' } });
  fireEvent.click(screen.getByRole('button', { name: 'Подготовить уточнение' }));
  expect(composer.value).toMatch(/^Мой существующий черновик\n\n/);
  expect(composer.value).toContain('Проверить прототип');
  expect(composer.value).toContain('Какой срок допустим?');
  expect(composer.value).toContain('предложи новую рекомендацию');
  expect(mocks.ai).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.append).not.toHaveBeenCalled();
});

function admittedSession(waiting = Promise.resolve()) {
  const uid='synthetic-eric',scope=createOwnerDeletionScope(uid),rows=new Map();
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const recovery=createAccountDeletionRecovery({storage});
  let held=false;
  const locks={request:vi.fn(async(name,{mode,signal},cb)=>{
    expect(mode).toBe('shared');await waiting;
    if(signal.aborted)throw Error('queued-aborted');
    held=true;try{return await cb({name,mode});}finally{held=false;}
  })};
  const admission=createDemoOwnerAdmission({enabled:true,origin:'http://127.0.0.1:18081',
    ownerUid:uid,auth:{currentUser:{uid}},storage,locks,scope,
    transport:{start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()},waitMs:3000});
  return {uid,admission,locks,held:()=>held,intent:()=>recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true})};
}

function renderAdmitted(tab) {
  return render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <TestWorkspace/>
  </OwnerDeletionBoundary>);
}
test('C1 session send admits user write, provider and assistant write separately',async()=>{
  const tab=admittedSession(),events=[];
  mocks.create.mockImplementationOnce(async()=>{expect(tab.held()).toBe(true);events.push('user');return {id:'session-abc',title:'Сеанс'};});
  mocks.ai.mockImplementationOnce(async()=>{expect(tab.held()).toBe(true);events.push('provider');return {response:'Synthetic answer'};});
  mocks.append.mockImplementationOnce(async(_uid,_sid,turn)=>{expect(tab.held()).toBe(true);events.push(turn.role);});
  renderAdmitted(tab);send();
  await waitFor(()=>expect(mocks.append).toHaveBeenCalledOnce());
  expect(events).toEqual(['user','provider','assistant']);
  expect(tab.locks.request).toHaveBeenCalledTimes(3);
});
test('C1 queued initial turn does not allocate or call provider after recovery intent',async()=>{
  let release;const tab=admittedSession(new Promise(r=>{release=r;}));
  renderAdmitted(tab);send();
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.create).not.toHaveBeenCalled();expect(mocks.ai).not.toHaveBeenCalled();
});
test('C1 settled initial write after recovery intent cannot dispatch provider',async()=>{
  const tab=admittedSession();let finish;
  mocks.create.mockImplementationOnce(()=>{expect(tab.held()).toBe(true);return new Promise(r=>{finish=r;});});
  renderAdmitted(tab);send();
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  tab.intent();await act(async()=>finish({id:'session-abc',title:'Сеанс'}));
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.ai).not.toHaveBeenCalled();expect(mocks.append).not.toHaveBeenCalled();
});
test('C1 provider promise holds admission; late reply cannot append after recovery intent',async()=>{
  const tab=admittedSession();let finish;
  mocks.ai.mockImplementationOnce(()=>{expect(tab.held()).toBe(true);return new Promise(r=>{finish=r;});});
  renderAdmitted(tab);send();
  await waitFor(()=>expect(mocks.ai).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  tab.intent();await act(async()=>finish({response:'Synthetic late reply'}));
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.append).not.toHaveBeenCalled();expect(mocks.ai).toHaveBeenCalledOnce();
});
