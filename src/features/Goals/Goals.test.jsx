import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Goals from './Goals';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';
import {
  createGoal, newGoalId, newSubtaskId, removeGoal, updateGoal
} from './goalOperations';

vi.mock('./goalOperations', () => ({
  createGoal: vi.fn(), newGoalId: vi.fn(), newSubtaskId: vi.fn(),
  removeGoal: vi.fn(), updateGoal: vi.fn()
}));
beforeEach(() => {
  vi.clearAllMocks();
  newGoalId.mockReturnValue('synthetic-goal-id');
  newSubtaskId.mockReturnValue('synthetic-subtask-id');
  createGoal.mockResolvedValue('synthetic-goal-id');
  updateGoal.mockResolvedValue(undefined);
  removeGoal.mockResolvedValue(undefined);
});

const goal = {
  id: 'g1', text: 'Синтетическая цель', type: 'checklist',
  subItems: [
    { id: 'a', text: 'Первый шаг', completed: true },
    { id: 'b', text: 'Второй шаг', completed: false }
  ], completed: false
};

test('new goal needs no due date and uses idempotent document ID', async () => {
  render(<Goals goals={[]} userId="synthetic-uid" />);
  fireEvent.change(screen.getByLabelText('Название цели'), {
    target: { value: 'Цель без срока' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Создать цель' }));
  await waitFor(() => expect(createGoal).toHaveBeenCalledWith(
    'synthetic-uid', 'synthetic-goal-id',
    expect.objectContaining({ text: 'Цель без срока', dueDay: '' })
  ));
  expect(screen.getByText('Цель сохранена')).toBeInTheDocument();
});

test('status board shows exact progress without auto-completing parent goal', () => {
  render(<Goals goals={[goal]} userId="synthetic-uid" />);
  expect(screen.getByText('1 из 2 подзадач')).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: 'Выполнено подзадач' }))
    .toHaveAttribute('aria-valuenow', '50');
  expect(screen.getByRole('button', { name: 'В работе' })).toHaveAttribute('aria-pressed', 'true');
});

test('checked subtask uses absolute transaction update and only backend-verified feedback', async () => {
  const onFeedback = vi.fn();
  render(<Goals goals={[goal]} userId="synthetic-uid" onFeedback={onFeedback} />);
  const checkbox = screen.getByRole('checkbox', { name: 'Второй шаг' });
  fireEvent.click(checkbox);
  await waitFor(() => expect(updateGoal).toHaveBeenCalledWith('synthetic-uid', 'g1', {
    kind: 'toggleSubtask', target: { id: 'b', text: 'Второй шаг' }, completed: true
  }));
  expect(onFeedback).not.toHaveBeenCalled();
  expect(checkbox).not.toBeChecked();
});

test('write failure remains visible and does not falsely change a checkbox', async () => {
  updateGoal.mockRejectedValue(new Error('Сеть недоступна'));
  render(<Goals goals={[goal]} userId="synthetic-uid" />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Второй шаг' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Сеть недоступна');
  expect(screen.getByRole('checkbox', { name: 'Второй шаг' })).not.toBeChecked();
});

test('explicit completed action triggers feedback only after confirmed transaction', async () => {
  const onFeedback = vi.fn();
  render(<Goals goals={[goal]} userId="synthetic-uid" onFeedback={onFeedback} />);
  fireEvent.click(screen.getByRole('button', { name: 'Завершены' }));
  await waitFor(() => expect(updateGoal).toHaveBeenCalledWith(
    'synthetic-uid', 'g1', { kind: 'status', status: 'completed' }));
  expect(onFeedback).toHaveBeenCalledTimes(1);
});

test('goal delete requires explicit confirmation', async () => {
  const oldConfirm = window.confirm;
  window.confirm = vi.fn(() => false);
  try {
    render(<Goals goals={[goal]} userId="synthetic-uid" />);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить цель' }));
    expect(removeGoal).not.toHaveBeenCalled();
  } finally {
    window.confirm = oldConfirm;
  }
});

test('M6c: deleting a source-linked goal warns that the owner decision remains in session history', () => {
  const oldConfirm = window.confirm;
  window.confirm = vi.fn(() => false);
  try {
    render(<Goals goals={[{
      ...goal, sourceType: 'user-accepted-ai-recommendation',
      sourceRecommendationKey: 'r-assistant-0', sessionId: 'saved-session'
    }]} userId="synthetic-uid"/>);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить цель' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(
      'Исходное решение по рекомендации останется в истории сеанса'));
    expect(removeGoal).not.toHaveBeenCalled();
  } finally {
    window.confirm = oldConfirm;
  }
});

test('malformed legacy subtask is visible as a warning without UI crash', () => {
  render(<Goals userId="synthetic-uid" goals={[{
    ...goal, id: 'malformed', subItems: [null, { text: 'Сохранившийся шаг', completed: false }]
  }]} />);
  expect(screen.getByText('Не удалось прочитать подзадачу. Исходные данные не изменены.'))
    .toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Сохранившийся шаг' }))
    .not.toBeChecked();
});

test('goal creator starts as a single compact field with optional details closed', () => {
  render(<Goals goals={[]} userId="synthetic-uid" />);
  expect(screen.getByRole('textbox', { name: 'Название цели' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Дополнительные параметры цели' }))
    .toHaveAttribute('aria-expanded', 'false');
  // Keep the form mounted for reversible CSS animation and draft survival.
  expect(document.querySelector('.reflect-goals-advanced-motion'))
    .toHaveAttribute('aria-hidden', 'true');
  expect(screen.getByLabelText(/Зачем это нужно/)).toBeInTheDocument();
  expect(screen.getByLabelText(/Срок/)).toBeInTheDocument();
  expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
});

test('advanced fields keep typed purpose and steps when collapsed and reopened', () => {
  render(<Goals goals={[]} userId="synthetic-uid" />);
  const options = screen.getByRole('button', { name: 'Дополнительные параметры цели' });
  fireEvent.click(options);
  fireEvent.change(screen.getByLabelText(/Зачем это нужно/), {
    target: { value: 'Личное намерение' }
  });
  fireEvent.change(screen.getByLabelText('Шаг новой цели'), {
    target: { value: 'Тихий первый шаг' }
  });
  fireEvent.click(options);
  expect(document.querySelector('.reflect-goals-advanced-motion'))
    .toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(options);
  expect(document.querySelector('.reflect-goals-advanced-motion'))
    .toHaveAttribute('aria-hidden', 'false');
  expect(screen.getByLabelText(/Зачем это нужно/)).toHaveValue('Личное намерение');
  expect(screen.getByLabelText('Шаг новой цели')).toHaveValue('Тихий первый шаг');
  fireEvent.click(screen.getByRole('button', { name: 'Добавить шаг' }));
  expect(screen.getByText('Тихий первый шаг')).toBeInTheDocument();
});

test('transaction-confirmed goal appears immediately and snapshot replaces echo once', async () => {
  const { rerender } = render(<Goals goals={[]} userId="synthetic-uid" />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Название цели' }), {
    target: { value: 'Новая подтверждённая цель' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Создать цель' }));
  await waitFor(() => expect(screen.getByRole('article', { name: 'Новая подтверждённая цель' }))
    .toBeInTheDocument());
  rerender(<Goals userId="synthetic-uid" goals={[{
    ...goal, id: 'synthetic-goal-id', text: 'Новая подтверждённая цель'
  }]} />);
  await waitFor(() => expect(screen.getAllByRole('article', { name: 'Новая подтверждённая цель' }))
    .toHaveLength(1));
});

test('paused and completed goals are accessible but hidden until their filter is selected', () => {
  render(<Goals userId="synthetic-uid" goals={[
    goal,
    { ...goal, id: 'g2', text: 'Пауза', status: 'paused' },
    { ...goal, id: 'g3', text: 'Сделано', status: 'completed', completed: true }
  ]} />);
  expect(screen.queryByRole('article', { name: 'Пауза' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /На паузе/ }));
  expect(screen.getByRole('article', { name: 'Пауза' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /Завершены/ }));
  expect(screen.getByRole('article', { name: 'Сделано' })).toBeInTheDocument();
});

test('user-confirmed linked goal exposes its actual source session without mutations', () => {
  const onOpenSession = vi.fn();
  render(<Goals userId="synthetic-uid" goals={[{
    ...goal, sessionId: 'saved-session', sourceRecommendationKey: 'r-a1-0'
  }]} onOpenSession={onOpenSession}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Источник: открыть сеанс' }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('saved-session', null);
  expect(updateGoal).not.toHaveBeenCalled();
  expect(createGoal).not.toHaveBeenCalled();
});

test('source-linked goal opens the exact saved assistant answer without mutations', () => {
  const onOpenSession = vi.fn();
  render(<Goals userId="synthetic-uid" goals={[{
    ...goal, sessionId: 'saved-session',
    sourceAssistantMessageId: 'assistant-answer-verified',
    sourceRecommendationKey: 'r-assistant-answer-verified-0'
  }]} onOpenSession={onOpenSession}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Источник: открыть ответ Reflect' }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(
    'saved-session', 'assistant-answer-verified');
  expect(updateGoal).not.toHaveBeenCalled();
});

test('authored criterion is a collapsed, reversible disclosure and never marks goal complete', () => {
  render(<Goals userId="synthetic-uid" goals={[{
    ...goal, successCriteria: 'URL открывается и форма работает',
    purpose: 'Избыточное объяснение', sourceType: 'user-accepted-ai-recommendation',
    sessionId: 's1', completed: false, status: 'active'
  }]}/>);
  const trigger=screen.getByRole('button',{name:'Критерий выполнения'});
  const panel=document.getElementById(trigger.getAttribute('aria-controls'));
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(panel).toHaveAttribute('aria-hidden','true');
  expect(panel).toHaveTextContent('URL открывается и форма работает');
  expect(screen.queryByText('Избыточное объяснение')).toBeNull();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','true');
  expect(panel).toHaveAttribute('aria-hidden','false');
  fireEvent.click(trigger);
  expect(panel).toHaveAttribute('aria-hidden','true');
  expect(screen.getByRole('progressbar')).toHaveAccessibleDescription('Прогресс шагов не подтверждает достижение результата.');
  expect(screen.getByRole('button', { name: 'В работе' })).toHaveAttribute('aria-pressed', 'true');
  expect(updateGoal).not.toHaveBeenCalled();
});
test('saved goal edit and step edit cancel retain semantic focus and do not mutate',()=>{
  render(<Goals userId="synthetic-uid" goals={[goal]}/>);
  const card=screen.getByRole('article',{name:goal.text});
  const edit=screen.getByRole('button',{name:'Редактировать цель'});
  fireEvent.click(edit);
  expect(edit).toHaveAttribute('aria-expanded','true');
  expect(card.querySelector('.reflect-goal-edit input')).toHaveFocus();
  fireEvent.keyDown(card.querySelector('.reflect-goal-edit input'),{key:'Escape'});
  expect(edit).toHaveAttribute('aria-expanded','false');
  expect(edit).toHaveFocus();
  const step=screen.getByRole('button',{name:'Изменить: Второй шаг'});
  fireEvent.click(step);
  const input=screen.getByRole('textbox',{name:'Изменить подзадачу'});
  expect(input).toHaveValue('Второй шаг');
  expect(input).toHaveFocus();
  fireEvent.keyDown(input,{key:'Escape'});
  expect(step).toHaveFocus();
  expect(updateGoal).not.toHaveBeenCalled();
});

test('M7b: only a current accepted linked goal offers direct return to its source session', () => {
  const onOpenGoalReturn = vi.fn();
  const linked = {
    ...goal, sourceType: 'user-accepted-ai-recommendation',
    sourceRecommendationKey: 'r-assistant-a-0',
    sourceAssistantMessageId: 'assistant-a',
    sessionId: 'saved-session'
  };
  const session = {
    id: 'saved-session', recommendationDecisions: {
      'r-assistant-a-0': {
        status: 'accepted', goalId: 'g1', assistantMessageId: 'assistant-a'
      }
    }
  };
  const { rerender } = render(<Goals goals={[linked]} sessions={[session]}
    userId="synthetic-uid" onOpenGoalReturn={onOpenGoalReturn}/>);
  fireEvent.click(screen.getByRole('button', {
    name: 'Записать результат по цели'
  }));
  expect(onOpenGoalReturn).toHaveBeenCalledExactlyOnceWith('g1');
  expect(updateGoal).not.toHaveBeenCalled();

  rerender(<Goals goals={[linked]} sessions={[{
    ...session, recommendationDecisions: {
      'r-assistant-a-0': { ...session.recommendationDecisions['r-assistant-a-0'],
        goalRemovedAt: { seconds: 1 } }
    }
  }]} userId="synthetic-uid" onOpenGoalReturn={onOpenGoalReturn}/>);
  expect(screen.queryByRole('button', { name: 'Записать результат по цели' }))
    .not.toBeInTheDocument();
});

test('M7b: ordinary and foreign-session goals never offer return action', () => {
  const onOpenGoalReturn = vi.fn();
  render(<Goals goals={[goal]} sessions={[{
    id: 'unrelated', recommendationDecisions: {}
  }]} userId="synthetic-uid" onOpenGoalReturn={onOpenGoalReturn}/>);
  expect(screen.queryByRole('button', { name: 'Записать результат по цели' }))
    .not.toBeInTheDocument();
  expect(onOpenGoalReturn).not.toHaveBeenCalled();
});

test('M7a: goal shows only user-authored returns from its own saved session', () => {
  const sharedGoal = {
    ...goal, sessionId: 'saved-session',
    sourceType: 'user-accepted-ai-recommendation'
  };
  render(<Goals userId="synthetic-uid" goals={[sharedGoal]} sessions={[{
    id: 'saved-session',
    returnCheckIns: [
      { id: 'v1', type: 'return-check-in', author: 'user',
        goalId: 'g1', text: 'Проверил рабочую форму',
        nextStep: 'Проверить ввод на мобильном' },
      { id: 'other', type: 'return-check-in', author: 'user',
        goalId: 'another-goal', text: 'Не связанное наблюдение' },
      { id: 'fabricated', type: 'return-check-in', author: 'assistant',
        goalId: 'g1', text: 'Фальшивое завершение AI' }
    ]
  }]}/>);
  expect(screen.getByText('Ваши возвращения к цели (1)')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Ваши возвращения к цели (1)'));
  expect(screen.getByText('Проверил рабочую форму')).toBeInTheDocument();
  expect(screen.getByText(/Проверить ввод на мобильном/)).toBeInTheDocument();
  expect(screen.queryByText('Не связанное наблюдение')).toBeNull();
  expect(screen.queryByText('Фальшивое завершение AI')).toBeNull();
  expect(screen.getByRole('button', { name: 'В работе' }))
    .toHaveAttribute('aria-pressed', 'true');
  expect(updateGoal).not.toHaveBeenCalled();
});

test('M7a: returns do not leak from another session with a different source ID', () => {
  render(<Goals userId="synthetic-uid" goals={[{
    ...goal, sessionId: 'owner-session'
  }]} sessions={[{
    id: 'other-session', returnCheckIns: [{
      id: 'v1', goalId: 'g1', type: 'return-check-in',
      author: 'user', text: 'Приватная запись другой темы'
    }]
  }]}/>);
  expect(screen.queryByText(/Ваши возвращения к цели/)).not.toBeInTheDocument();
  expect(screen.queryByText('Приватная запись другой темы')).not.toBeInTheDocument();
});

test('Journey opens a specific confirmed goal, including paused goals, without writing', () => {
  const selected = { ...goal, id: 'paused-from-map',
    text: 'Цель со ссылкой', status: 'paused' };
  render(<Goals goals={[selected]} userId="synthetic-uid"
    focusGoalId="paused-from-map"/>);
  expect(screen.getByRole('tab',{name:/На паузе/}))
    .toHaveAttribute('aria-selected','true');
  expect(screen.getByRole('article',{name:'Цель со ссылкой'}))
    .toHaveClass('reflect-goal-card--source-focus');
  expect(updateGoal).not.toHaveBeenCalled();
});

function admittedGoals(waiting = Promise.resolve()) {
  const uid='synthetic-uid', scope=createOwnerDeletionScope(uid), rows=new Map();
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const recovery=createAccountDeletionRecovery({storage});
  let held=false;
  const locks={request:vi.fn(async(name,{mode,signal},cb)=>{
    expect(mode).toBe('shared'); await waiting;
    if(signal.aborted) throw Error('queued-aborted');
    held=true;try{return await cb({name,mode});}finally{held=false;}
  })};
  const admission=createDemoOwnerAdmission({enabled:true,origin:'http://127.0.0.1:18081',
    ownerUid:uid,auth:{currentUser:{uid}},storage,locks,scope,
    transport:{start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()},waitMs:3000});
  return {uid,admission,locks,held:()=>held,intent:()=>recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true})};
}
function renderAdmittedGoals(tab, items=[]) {
  return render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <Goals userId={tab.uid} goals={items}/>
  </OwnerDeletionBoundary>);
}
test('C1 goal create retains one ID after uncertain acknowledgement and holds admission',async()=>{
  const tab=admittedGoals();
  let reject;
  createGoal.mockImplementationOnce((_uid,_id,_draft,check)=>{
    expect(tab.held()).toBe(true);check();return new Promise((_,r)=>{reject=r;});
  });
  renderAdmittedGoals(tab);
  fireEvent.change(screen.getByLabelText('Название цели'),{target:{value:'Synthetic goal'}});
  fireEvent.click(screen.getByRole('button',{name:'Создать цель'}));
  await waitFor(()=>expect(createGoal).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  await act(async()=>reject(Error('unavailable')));
  expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  expect(screen.getByLabelText('Название цели')).toHaveValue('Synthetic goal');
  createGoal.mockImplementationOnce(async(_uid,_id,_draft,check)=>{expect(tab.held()).toBe(true);check();});
  fireEvent.click(screen.getByRole('button',{name:'Создать цель'}));
  expect(await screen.findByText('Цель сохранена')).toBeInTheDocument();
  expect(newGoalId).toHaveBeenCalledOnce();
  expect(createGoal.mock.calls[0][1]).toBe(createGoal.mock.calls[1][1]);
});
test('C1 queued goal create cannot allocate or dispatch after recovery intent',async()=>{
  let release;const tab=admittedGoals(new Promise(r=>{release=r;}));
  renderAdmittedGoals(tab);
  fireEvent.change(screen.getByLabelText('Название цели'),{target:{value:'Synthetic goal'}});
  fireEvent.click(screen.getByRole('button',{name:'Создать цель'}));
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(newGoalId).not.toHaveBeenCalled();expect(createGoal).not.toHaveBeenCalled();
});
test('C1 goal status/subtask mutation holds admission through settlement',async()=>{
  const tab=admittedGoals();let finish;
  updateGoal.mockImplementationOnce((_uid,_id,action,check)=>{
    expect(tab.held()).toBe(true);check();
    expect(action.kind).toBe('toggleSubtask');
    return new Promise(r=>{finish=r;});
  });
  renderAdmittedGoals(tab,[goal]);
  fireEvent.click(screen.getByRole('checkbox',{name:'Второй шаг'}));
  await waitFor(()=>expect(updateGoal).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  await act(async()=>finish());
  expect(await screen.findByText('Сохранено')).toBeInTheDocument();
  expect(tab.held()).toBe(false);
});
test('C1 confirmed goal deletion is admitted and blocked if intent arrives in queue',async()=>{
  let release;const tab=admittedGoals(new Promise(r=>{release=r;}));
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
  try {
    renderAdmittedGoals(tab,[goal]);
    fireEvent.click(screen.getByRole('button',{name:'Удалить цель'}));
    await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
    tab.intent();await act(async()=>release());
    expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
    expect(removeGoal).not.toHaveBeenCalled();
  } finally {confirm.mockRestore();}
});


test('Goals workspace groups actual session IDs, keeps standalone goals separate and retains progress',()=>{
  render(<Goals userId="synthetic-uid" sessions={[{id:'s1',title:'Одинаковый заголовок'},{id:'s2',title:'Одинаковый заголовок'}]}
    goals={[{...goal,id:'g-a',text:'Первая цель',sessionId:'s1'},
      {...goal,id:'g-b',text:'Вторая цель',sessionId:'s1'},
      {...goal,id:'g-c',text:'Другой сеанс',sessionId:'s2'},
      {...goal,id:'g-d',text:'Своя цель'}]}/>);
  const linked=screen.getAllByRole('region',{name:'Цели сеанса: Одинаковый заголовок'});
  expect(linked).toHaveLength(2);
  expect(linked[0].querySelectorAll('.reflect-diary-event-marker')).toHaveLength(2);
  expect(linked[0]).toHaveTextContent('Первая цель');
  expect(linked[0]).toHaveTextContent('Вторая цель');
  expect(linked[0]).not.toHaveTextContent('Другой сеанс');
  expect(linked[1]).toHaveTextContent('Другой сеанс');
  expect(screen.getByRole('region',{name:'Самостоятельные цели'})).toHaveTextContent('Своя цель');
  expect(screen.getAllByRole('progressbar',{name:'Выполнено подзадач'})).toHaveLength(4);
  expect(createGoal).not.toHaveBeenCalled();
  expect(updateGoal).not.toHaveBeenCalled();
});
test('Goals groups stored AI proposal and active goal under the same rail and never shows pending proposals in completed filter',()=>{
  const draft={title:'Проверить оплату',purpose:'Подтвердить результат',step:'Проверить счёт',criteria:'Деньги поступили',dueDay:'',sourceRefs:['current-message']};
  const sessions=[{id:'s1',title:'Коммерческий тест',chatHistory:[
    {id:'u1',role:'user',content:'Проверить поступление денег'},
    {id:'a1',role:'assistant',interaction:{version:'reflect.interaction.v1',stage:'synthesize',intent:'plan',clarifyingQuestion:'',unknowns:[],insights:[],safetyFlags:['none'],recommendationCandidates:[{title:'Проверить счёт',rationale:'Ожидается оплата',sourceRefs:['current-message']}],goalCandidates:[draft]}}
  ]}];
  render(<Goals userId="synthetic-uid" sessions={sessions}
    goals={[{...goal,id:'g-a',text:'Сохранённая цель',sessionId:'s1'}]}/>);
  const group=screen.getByRole('region',{name:'Цели сеанса: Коммерческий тест'});
  expect(group).toHaveTextContent('Сохранённая цель');
  expect(group).toHaveTextContent(draft.title);
  expect(group.querySelectorAll('.reflect-diary-event-marker')).toHaveLength(2);
  expect(screen.getByRole('button',{name:'Создать цель AI'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab',{name:/Завершены/}));
  expect(screen.queryByRole('button',{name:'Создать цель AI'})).not.toBeInTheDocument();
  expect(createGoal).not.toHaveBeenCalled();
});


test('saved review rows preserve distinct roles and exact source navigation without writes', () => {
  const linked={...goal,sessionId:'session-review',sourceType:'user-accepted-ai-recommendation',
    sourceRecommendationKey:'r',sourceAssistantMessageId:'a0',status:'active'};
  const meta={version:'reflect.goal-review.v1',goalId:'g1',sourceAssistantMessageId:'a0'};
  const session={id:'session-review',title:'Тест анализа',recommendationDecisions:{r:{status:'accepted',goalId:'g1',assistantMessageId:'a0'}},
    chatHistory:[
      {id:'a0',role:'assistant',content:'Источник'},
      {id:'u1',role:'user',goalReview:meta,content:'Первый обзор'},
      {id:'a1',role:'assistant',sourceTurnId:'u1',content:'Исторический ответ'},
      {id:'u2',role:'user',goalReview:meta,content:'Второй обзор'},
      {id:'a2',role:'assistant',sourceTurnId:'u2',content:'Новая оценка',goalInstructorVersion:'reflect.goal-instructor.v1'}
    ]};
  const onOpenSession=vi.fn();
  render(<Goals goals={[linked]} sessions={[session]} userId="synthetic-uid" onOpenSession={onOpenSession}/>);
  const trigger=screen.getByRole('button',{name:'Анализ Reflect (2)'});
  expect(trigger).toHaveAttribute('aria-expanded','false');
  fireEvent.click(trigger);
  const panel=document.getElementById(trigger.getAttribute('aria-controls'));
  const articles=panel.querySelectorAll('.reflect-goal-review-entry');
  expect(articles).toHaveLength(2);
  expect(articles[0]).toHaveTextContent('Инструктор цели');
  expect(articles[1]).toHaveTextContent('Исторический ответ');
  for(const article of articles){
    const row=article.querySelector('.reflect-detail-row');
    expect(row.firstElementChild.tagName.toLowerCase()).toBe('svg');
    expect(row.lastElementChild).toHaveClass('reflect-detail-row-content');
  }
  fireEvent.click(articles[0].querySelector('.reflect-goal-source-link'));
  expect(onOpenSession).toHaveBeenCalledWith('session-review','a2');
  expect(updateGoal).not.toHaveBeenCalled();
});

const identityRead=vi.hoisted(()=>vi.fn());
vi.mock('../../api/reflectRailwayService',()=>({readRailwayReplyIdentity:identityRead}));
const verifiedSourceIdentity={taskRole:'conversation',method:'support',selection:'inherited',
 model:'grok-4.3',promptVersion:'reflect.interaction.v1',effectiveSettings:{assistantRole:'mentor',
 responseTone:'supportive',responseDepth:'deep',empathyLevel:'high',addressForm:'ty',
 askClarifyingQuestions:true,recommendationsEnabled:false}};
const identityUser={id:'user-source-1234567890',role:'user',content:'Синтетический вопрос'};
const identityAnswer={id:'assistant-source-1234567890',sourceTurnId:identityUser.id,role:'assistant',
 content:'Синтетический исходный ответ',interactionMode:'coach',
 interaction:{version:'reflect.interaction.v1'}};

test('A6 saved goal projects accepted source independently of edited goal text and loses proof if link is removed',async()=>{
 identityRead.mockReset().mockResolvedValue(verifiedSourceIdentity);
 const linked={...goal,text:'Изменённая владельцем цель',sessionId:'s1',sourceType:'user-accepted-ai-recommendation',
  sourceRecommendationKey:'r1',sourceAssistantMessageId:identityAnswer.id,status:'active'};
 const session={id:'s1',ownerUid:'synthetic-uid',title:'Сеанс',chatHistory:[identityUser,identityAnswer],
  recommendationDecisions:{r1:{status:'accepted',goalId:linked.id,assistantMessageId:identityAnswer.id}}};
 const view=render(<Goals goals={[linked]} sessions={[session]} userId="synthetic-uid" replyIdentityEnabled/>);
 expect(identityRead).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Исходный ответ · Reflect · Коучинг'}));
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await screen.findByRole('button',{name:'Исходный ответ · Reflect · Поддержка'});
 expect(screen.getByText('Изменённая владельцем цель')).toBeInTheDocument();
 expect(screen.getByText(/Сведения относятся к исходному ответу/)).toBeInTheDocument();
 expect(identityRead).toHaveBeenCalledOnce();
 expect(updateGoal).not.toHaveBeenCalled();
 view.rerender(<Goals goals={[linked]} sessions={[{...session,recommendationDecisions:{}}]} userId="synthetic-uid" replyIdentityEnabled/>);
 expect(screen.getByText('Исходный ответ: сведения не подтверждены')).toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Исходный ответ · Reflect · Поддержка'})).not.toBeInTheDocument();
});
