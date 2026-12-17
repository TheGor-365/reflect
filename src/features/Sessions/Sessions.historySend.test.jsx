import React from 'react';
import { act, render, fireEvent, screen, waitFor } from '@testing-library/react';
import Sessions from './Sessions';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';

const mocks = vi.hoisted(() => ({
  append: vi.fn(), create: vi.fn(), history: vi.fn(),
  regular: vi.fn(), save: vi.fn(), clearFeedback: vi.fn(),
  context: vi.fn(), saveMode: vi.fn()
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('../../api/reflectAssistantService', () => ({
  AI_SESSION_ENABLED: true, getAnalysisFromAI: mocks.regular
}));
vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiRecoveryEnabled: true, readRailwayTurnStatus: vi.fn()
}));
vi.mock('../../api/sessionMemoryReplyService', () => ({
  sessionMemoryReplyUiEnabled: true,
  sendSessionMemoryReply: mocks.history
}));
vi.mock('../../api/ownerContextLevel', () => ({
  readOwnerContextLevel: mocks.context,
  readOwnerSessionContext: async()=>{const value=await mocks.context();return typeof value==='string'?{contextLevel:value,sessionContextEnabled:true}:value;},
  readOwnerInteractionMode: vi.fn().mockResolvedValue('reflection')
}));
vi.mock('./sessionModePersistence', () => ({
  saveSessionMode: mocks.saveMode
}));
vi.mock('./sessionPersistence', () => ({
  appendDurableTurn: mocks.append, createDurableSession: mocks.create
}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle', save: mocks.save, clearFeedback: mocks.clearFeedback
  })
}));
vi.mock('./SessionMemoryReview', () => ({
  default: ({ onConfirmHistory,modeSuggestion,draftMessage }) => (
    <>
    <button type="button" onClick={() => onConfirmHistory({
      sourceId: 'synthetic-session', message: 'Это новый вопрос',
      requestId: 'synthetic-request-123456',
      grantId: 'grant-synthetic123456789',
      approvedDigest: 'a'.repeat(64), confirmed: true,
      contextLevel: 'optimal'
    })}>Отправить просмотренную историю (тест)</button>
    {modeSuggestion&&<button type="button" onClick={()=>onConfirmHistory({sourceId:'synthetic-session',message:draftMessage,
      requestId:'synthetic-request-123456',grantId:'grant-synthetic123456789',approvedDigest:'a'.repeat(64),confirmed:true,
      contextLevel:'optimal',suggestedMode:modeSuggestion.method})}>Сменить режим и отправить просмотренную историю (тест)</button>}
    </>
  )
}));
vi.mock('./SessionEvidenceLedger', () => ({
  default: () => null
}));
vi.mock('./SessionReturnCheckIn', () => ({
  default: ({onAnalyzeGoal, analysisDisabled}) => onAnalyzeGoal ? <button disabled={analysisDisabled} onClick={()=>onAnalyzeGoal('g-review','')}>Проанализировать цель</button> : null
}));
vi.mock('../../components/common/ProtectedDraftControls', () => ({
  default: () => null
}));
vi.mock('./ChatMessage', () => ({
  default: ({ message }) => <p>{message.content}</p>
}));
vi.mock('./ReplyRecoveryPanel', () => ({
  default: () => <span data-testid="unconfirmed-reply-panel">Receipt required</span>
}));

const base = {
  userId: 'synthetic-eric', currentSessionId: 'synthetic-session',
  sessions: [{
    id: 'synthetic-session', title: 'Исходный вопрос',
    chatHistory: [{
      id: 'user-prior', role: 'user', content: 'Прежний вымышленный вопрос'
    }, {
      id: 'assistant-prior', role: 'assistant', content: 'Синтетический ответ'
    }],
    recommendations: [], exercises: []
  }],
  profile: { name: 'Synthetic' }, setCurrentSessionId: vi.fn()
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.append.mockResolvedValue('synthetic-session');
  mocks.context.mockResolvedValue('optimal');
  mocks.saveMode.mockResolvedValue('coach');
  mocks.history.mockResolvedValue({
    response: 'Ответ с историей', historyUsed: true,
    sourceTurnId: 'user-synthetic-request-123456',
    persistedByServer: true
  });
});
async function openHistoryTools() {
  fireEvent.click(screen.getByRole('button', { name: 'Инструменты сеанса' }));
  const item = await screen.findByRole('menuitem', { name: 'Контекст и история' });
  fireEvent.click(item);
  return screen.findByRole('button', {
    name: 'Отправить просмотренную историю (тест)'
  });
}
async function prepare() {
  render(<Sessions {...base}/>);
  fireEvent.change(screen.getByRole('textbox', {
    name: 'Сообщение для сеанса'
  }), { target: { value: 'Это новый вопрос' } });
  return openHistoryTools();
}

test('M3d3 stores exact owner turn before invoking one context-assisted provider call', async () => {
  const sequence = [];
  mocks.append.mockImplementation(async () => {
    sequence.push('commit'); return 'synthetic-session';
  });
  mocks.history.mockImplementation(async () => {
    sequence.push('provider');
    return { response: 'Ответ с историей', historyUsed: true,
      sourceTurnId: 'user-synthetic-request-123456', persistedByServer: true };
  });
  const button = await prepare();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.history).toHaveBeenCalledTimes(1));
  expect(sequence).toEqual(['commit', 'provider']);
  expect(mocks.append).toHaveBeenCalledExactlyOnceWith(
    'synthetic-eric','synthetic-session',
    expect.objectContaining({
      id:'user-synthetic-request-123456',
      contextMode:'consented-session',
      content:'Это новый вопрос', role:'user'
    })
  );
  expect(mocks.history.mock.calls[0][0]).toEqual({
    sessionId:'synthetic-session', requestId:'synthetic-request-123456',
    message:'Это новый вопрос', grantId:'grant-synthetic123456789',
    approvedDigest:'a'.repeat(64), confirmed:true,
    contextLevel:'optimal'
  });
  expect(mocks.regular).not.toHaveBeenCalled();
  expect(mocks.append).toHaveBeenCalledTimes(1); // answer saved on server
});

test('M3d3 Firestore write failure prevents any paid provider request', async () => {
  mocks.append.mockRejectedValueOnce(new Error('offline'));
  const button = await prepare();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole('alert'))
    .toHaveTextContent('не удалось сохранить'));
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.regular).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', {name:'Сообщение для сеанса'}))
    .toHaveValue('Это новый вопрос');
});

test('M3d3 network ambiguity never triggers a provider retry or ordinary fallback', async () => {
  mocks.history.mockRejectedValueOnce(new Error('history-result-unknown'));
  const button = await prepare();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole('alert'))
    .toHaveTextContent('мог быть оплачен'));
  expect(mocks.append).toHaveBeenCalledTimes(1);
  expect(mocks.history).toHaveBeenCalledTimes(1);
  expect(mocks.regular).not.toHaveBeenCalled();
});

test('M3d3 stale consent question is rejected before Firestore and provider', async () => {
  render(<Sessions {...base}/>);
  fireEvent.change(screen.getByRole('textbox', {
    name: 'Сообщение для сеанса'
  }), { target: { value: 'Уже другой вопрос' } });
  const button = await openHistoryTools();
  fireEvent.click(button);
  expect(mocks.append).not.toHaveBeenCalled();
  expect(mocks.history).not.toHaveBeenCalled();
});


test('M4.2 explicitly persisted session mode is included in consented user turn, not HTTP payload', async () => {
  mocks.append.mockResolvedValue('synthetic-session');
  const props = {
    ...base,
    sessions: [{ ...base.sessions[0], interactionMode: 'analytic' }]
  };
  render(<Sessions {...props}/>);
  fireEvent.change(screen.getByRole('textbox', {
    name: 'Сообщение для сеанса'
  }), { target: { value: 'Это новый вопрос' } });
  const button = await openHistoryTools();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.history).toHaveBeenCalledOnce());
  expect(mocks.append.mock.calls[0][2].interactionMode).toBe('analytic');
  expect(mocks.history.mock.calls[0][0]).not.toHaveProperty('interactionMode');
  expect(mocks.history).toHaveBeenCalledOnce();
});

test('UX R1: automatic mode save blocks history send until server readback', async () => {
  let finishSave;
  mocks.saveMode.mockImplementationOnce(() => new Promise(resolve => {
    finishSave = resolve;
  }));
  render(<Sessions {...base}/>);
  fireEvent.click(screen.getByRole('button', {
    name: 'Режим AI этого сеанса'
  }));
  fireEvent.click(screen.getByRole('option', { name: 'Коучинг' }));
  fireEvent.change(screen.getByRole('textbox', {
    name: 'Сообщение для сеанса'
  }), { target: { value: 'Это новый вопрос' } });
  const paid = await openHistoryTools();
  expect(screen.getByRole('button', {
    name: 'Отправить сообщение'
  })).toBeDisabled();
  fireEvent.click(paid);
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.append).not.toHaveBeenCalled();
  await waitFor(() => expect(mocks.saveMode).toHaveBeenCalledOnce());
  finishSave('coach');
  await waitFor(() => expect(screen.getByRole('button', {
    name: 'Отправить сообщение'
  })).toBeEnabled());
  fireEvent.click(paid);
  await waitFor(() => expect(mocks.history).toHaveBeenCalledOnce());
  expect(mocks.append.mock.calls[0][2].interactionMode).toBe('coach');
  expect(mocks.history.mock.calls[0][0]).not.toHaveProperty('interactionMode');
});

test.each([true, false])('P0: in-flight reply renders processing only, no premature missing-answer warning (context=%s)', async contextual => {
  let finishProvider;
  // The ordinary composer now uses history by default; explicitly exercise
  // both the new contextual route and the owner opt-out route.
  const provider = contextual ? mocks.history : mocks.regular;
  const other = contextual ? mocks.regular : mocks.history;
  mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:contextual});
  provider.mockImplementationOnce(() => new Promise(resolve => {
    finishProvider = resolve;
  }));
  const {rerender} = render(<Sessions {...base}/>);
  fireEvent.change(screen.getByRole('textbox', {name:'Сообщение для сеанса'}),
    {target:{value:'Вопрос для проверки ожидающего ответа'}});
  fireEvent.click(screen.getByRole('button', {name:'Отправить сообщение'}));
  await waitFor(() => expect(provider).toHaveBeenCalledOnce());
  expect(other).not.toHaveBeenCalled();
  const savedTurn = mocks.append.mock.calls.find(([, , turn]) => turn?.role === 'user')?.[2];
  expect(savedTurn).toBeDefined();
  expect(savedTurn.contextMode).toBe(contextual ? 'current-session' : undefined);
  // Simulate Firestore subscription readback while the provider is still busy.
  rerender(<Sessions {...base} sessions={[{
    ...base.sessions[0], chatHistory:[...base.sessions[0].chatHistory, savedTurn]
  }]}/>);
  expect(screen.getByText('Сеанс обрабатывается…')).toBeInTheDocument();
  expect(screen.queryByTestId('unconfirmed-reply-panel')).not.toBeInTheDocument();
  finishProvider({response:'Ответ подтверждён', persistedByServer:true});
  await waitFor(() => expect(screen.queryByText('Сеанс обрабатывается…'))
    .not.toBeInTheDocument());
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

test('C1 consented turn settles after intent without history egress or regular fallback',async()=>{
  const tab=admittedSession();let finish;
  mocks.append.mockImplementationOnce(()=>{expect(tab.held()).toBe(true);return new Promise(r=>{finish=r;});});
  render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <Sessions {...base}/>
  </OwnerDeletionBoundary>);
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Это новый вопрос'}});
  fireEvent.click(await openHistoryTools());
  await waitFor(()=>expect(mocks.append).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  tab.intent();await act(async()=>finish('synthetic-session'));
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.history).not.toHaveBeenCalled();expect(mocks.regular).not.toHaveBeenCalled();
});

test('ordinary capacity refusal reports saved turn and no automatic fallback',async()=>{
 mocks.history.mockRejectedValueOnce(new Error('context-capacity-exceeded'));
 render(<Sessions {...base}/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),
  {target:{value:'Проверка лимита контекста'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Контекст не помещается в лимит Reflect'));
 expect(screen.getByRole('alert')).toHaveTextContent('запрос к Grok не отправлен');
 expect(mocks.append).toHaveBeenCalledTimes(1);
 expect(mocks.history).toHaveBeenCalledTimes(1);
 expect(mocks.regular).not.toHaveBeenCalled();
});

test('AI goal review commits actual selected snapshot before one contextual call and retains composer draft',async()=>{
  const linked={...base.sessions[0],recommendationDecisions:{r:{status:'accepted',goalId:'g-review',assistantMessageId:'assistant-prior'}}};
  const goal={id:'g-review',sessionId:linked.id,sourceType:'user-accepted-ai-recommendation',sourceRecommendationKey:'r',sourceAssistantMessageId:'assistant-prior',
    text:'Получить оплату',successCriteria:'Деньги поступили',status:'active',subItems:[{id:'a',text:'Напомнить',completed:true}]};
  render(<Sessions {...base} sessions={[linked]} goals={[goal]}
    returnGoalIntent={{userId:base.userId,sessionId:linked.id,goalId:goal.id,requestId:'review-ui'}}/>);
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Не стирать мой черновик'}});
  const button=await screen.findByRole('button',{name:'Проанализировать цель'});
  await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(()=>expect(mocks.history).toHaveBeenCalledOnce());
  expect(mocks.regular).not.toHaveBeenCalled();
  expect(mocks.append).toHaveBeenCalledOnce();
  const turn=mocks.append.mock.calls[0][2];
  expect(turn.goalReview).toEqual({version:'reflect.goal-review.v1',goalId:goal.id,sourceAssistantMessageId:'assistant-prior'});
  expect(turn.content).toContain('[x] Напомнить');
  expect(turn.content).toContain('Критерий: Деньги поступили');
  expect(mocks.history.mock.calls[0][0].message).toBe(turn.content);
  expect(screen.getByRole('textbox',{name:'Сообщение для сеанса'})).toHaveValue('Не стирать мой черновик');
});

test('A6 inherited account Auto uses the unchanged explicit history approval and one committed turn',async()=>{
 mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:true,interactionMode:'auto'});
 const button=await prepare();
 fireEvent.click(button);
 await waitFor(()=>expect(mocks.history).toHaveBeenCalledOnce());
 expect(mocks.append).toHaveBeenCalledExactlyOnceWith('synthetic-eric','synthetic-session',
   expect.objectContaining({id:'user-synthetic-request-123456',role:'user',content:'Это новый вопрос',
     interactionMode:'auto',contextMode:'consented-session'}));
 expect(mocks.history.mock.calls[0][0]).toEqual({sessionId:'synthetic-session',requestId:'synthetic-request-123456',
   message:'Это новый вопрос',grantId:'grant-synthetic123456789',approvedDigest:'a'.repeat(64),confirmed:true,contextLevel:'optimal'});
 expect(mocks.regular).not.toHaveBeenCalled();
});
test('A6 changed context level after explicit preview prevents an Auto commit and paid request',async()=>{
 mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:true,interactionMode:'auto'});
 const button=await prepare();
 mocks.context.mockResolvedValue({contextLevel:'deep',sessionContextEnabled:true,interactionMode:'auto'});
 fireEvent.click(button);
 await screen.findByText(/не удалось сохранить/i);
 expect(mocks.append).not.toHaveBeenCalled();expect(mocks.history).not.toHaveBeenCalled();expect(mocks.regular).not.toHaveBeenCalled();
 expect(screen.getByRole('textbox',{name:'Сообщение для сеанса'})).toHaveValue('Это новый вопрос');
});


test.each([false,true])('A6 history switch commits one-turn override without changing session preference (inherited=%s)',async inherited=>{
  mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:true,interactionMode:'coach'});
  render(<Sessions {...base} sessions={[{...base.sessions[0],...(inherited?{}:{interactionMode:'coach'})}]}/>);
  const message='Хочу выговориться без советов';
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:message}});
  await openHistoryTools();
  fireEvent.click(await screen.findByRole('button',{name:'Сменить режим и отправить просмотренную историю (тест)'}));
  await waitFor(()=>expect(mocks.history).toHaveBeenCalledOnce());
  expect(mocks.append).toHaveBeenCalledExactlyOnceWith(base.userId,'synthetic-session',expect.objectContaining({
    id:'user-synthetic-request-123456',content:message,contextMode:'consented-session',interactionMode:'support'}));
  expect(mocks.history.mock.calls[0][0]).toEqual({sessionId:'synthetic-session',requestId:'synthetic-request-123456',
    message,grantId:'grant-synthetic123456789',approvedDigest:'a'.repeat(64),confirmed:true,contextLevel:'optimal'});
  expect(mocks.saveMode).not.toHaveBeenCalled();expect(mocks.regular).not.toHaveBeenCalled();
});
test('A6 changed inherited mode after preview blocks stale history switch before commit and provider',async()=>{
  mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:true,interactionMode:'coach'});
  render(<Sessions {...base}/>);
  const message='Хочу выговориться без советов';
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:message}});
  await openHistoryTools();
  const button=await screen.findByRole('button',{name:'Сменить режим и отправить просмотренную историю (тест)'});
  mocks.context.mockResolvedValue({contextLevel:'optimal',sessionContextEnabled:true,interactionMode:'auto'});
  fireEvent.click(button);
  await screen.findByText(/не удалось сохранить/i);
  expect(mocks.append).not.toHaveBeenCalled();expect(mocks.history).not.toHaveBeenCalled();expect(mocks.regular).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox',{name:'Сообщение для сеанса'})).toHaveValue(message);
});
