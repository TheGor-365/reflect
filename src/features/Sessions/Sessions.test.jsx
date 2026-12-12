import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { applyRecommendationDecision } from './recommendationDecisions';
import { saveHypothesisReview } from './hypothesisReviews';
vi.mock('./hypothesisReviews', () => ({saveHypothesisReview: vi.fn()}));
vi.mock('./recommendationDecisions', () => ({applyRecommendationDecision: vi.fn()}));
import Sessions from './Sessions';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  clearFeedback: vi.fn(),
  ai: vi.fn(), memory: vi.fn(), append:vi.fn(), create:vi.fn(), context:vi.fn(), status:vi.fn(), enabled:false
}));
// This suite verifies local session persistence/reply behavior, not signed
// Railway recovery. Transport authorization is exercised in dedicated tests.
vi.mock('../../api/reflectRailwayService', () => ({
  get railwayAiRecoveryEnabled() { return mocks.enabled; },
  readRailwayTurnStatus: mocks.status
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('../../api/reflectAssistantService', () => ({
  get AI_SESSION_ENABLED() { return mocks.enabled; },
  getAnalysisFromAI: mocks.ai
}));
vi.mock('../../api/sessionMemoryReplyService',()=>({
  get sessionMemoryReplyUiEnabled(){return mocks.enabled;},sendSessionMemoryReply:mocks.memory
}));
vi.mock('../../api/ownerContextLevel',()=>({readOwnerSessionContext:mocks.context,readOwnerContextLevel:async()=> (await mocks.context()).contextLevel,readOwnerInteractionMode:async()=> 'reflection'}));
vi.mock('./sessionPersistence',()=>({appendDurableTurn:mocks.append,createDurableSession:mocks.create}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle',
    save: mocks.save,
    clearFeedback: mocks.clearFeedback
  })
}));

const defaults = {
  sessions: [],
  profile: { name: 'Demo' },
  userId: 'demo-owner',
  currentSessionId: 'new',
  setCurrentSessionId: vi.fn(),
  onStartNewSession: vi.fn()
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue(true);
  mocks.enabled=false;
  mocks.context.mockResolvedValue({contextLevel:'deep',sessionContextEnabled:true});
  mocks.append.mockResolvedValue('session-test');
  mocks.memory.mockResolvedValue({response:'Контекстный ответ',persistedByServer:true,historyUsed:true});
  mocks.ai.mockResolvedValue({response:'Ответ без истории',persistedByServer:true});
});

test('new session renders full chat with bottom textarea and no fabricated assistant or context cards', () => {
  const { container } = render(<Sessions {...defaults} />);
  expect(screen.getByRole('heading', { name: 'Новый сеанс' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }).tagName).toBe('TEXTAREA');
  expect(container.querySelector('.reflect-session-compose-dock')).toContainElement(
    screen.getByRole('textbox', { name: 'Сообщение для сеанса' })
  );
  expect(screen.queryByText('Начните диалог...')).not.toBeInTheDocument();
  expect(screen.queryByText('Как это работает?')).not.toBeInTheDocument();
  expect(screen.queryByText(/Здравствуйте, Demo/)).not.toBeInTheDocument();
  expect(screen.getByText(/Пока ИИ недоступен/)).toBeInTheDocument();
  const composer = container.querySelector('.reflect-session-composer');
  expect(container.querySelector('.reflect-session-compose-dock').lastElementChild).toBe(composer);
  expect(container.querySelector('details.reflect-session-draft-settings')).not.toHaveAttribute('open');
  expect(screen.getByRole('button', { name: 'Отправить сообщение' })).toBeDisabled();
});

test('empty sessions state offers explicit start action', () => {
  const onStartNewSession = vi.fn();
  render(<Sessions {...defaults} currentSessionId={null} onStartNewSession={onStartNewSession} />);
  fireEvent.click(screen.getByRole('button', { name: 'Начать новый сеанс' }));
  expect(onStartNewSession).toHaveBeenCalledOnce();
});

test('Save to Diary persists via existing retry-safe hook, does not attempt AI, and clears on confirmation', async () => {
  render(<Sessions {...defaults} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }), {
    target: { value: 'Первый абзац\n\nВторой абзац' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить текст в дневник' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  const payload = mocks.save.mock.calls[0][0];
  expect(payload.title).toMatch(/Запись из размышления/);
  expect(payload.entries[0].text).toBe('Первый абзац\n\nВторой абзац');
  expect(mocks.ai).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Сообщение для сеанса' })).toHaveValue(''));
});

test('failed diary save retains full text in editable textarea', async () => {
  mocks.save.mockResolvedValueOnce(false);
  render(<Sessions {...defaults} />);
  const textbox = screen.getByRole('textbox', { name: 'Сообщение для сеанса' });
  fireEvent.change(textbox, { target: { value: 'Конфиденциальная синтетическая запись' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить текст в дневник' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(textbox).toHaveValue('Конфиденциальная синтетическая запись');
});

test('historical sessions show stored messages but omit empty recommendations panels', () => {
  const session = {
    id: 'history-1',
    title: 'Исторический сеанс',
    chatHistory: [{ id: 'a1', role: 'user', content: 'Синтетическая запись' }],
    recommendations: [],
    exercises: []
  };
  render(<Sessions {...defaults} sessions={[session]} currentSessionId="history-1" />);
  expect(screen.getByText('Синтетическая запись')).toBeInTheDocument();
  expect(screen.queryByRole('complementary', { name: 'Результаты сеанса' })).not.toBeInTheDocument();
});


test('Sessions navigation opens the actual saved library rather than empty chat', () => {
  const session = { id: 'saved-1', title: 'Разговор о выборе',
    chatHistory: [{ role: 'user', content: 'Найти направление' }] };
  const onCloseLibrary = vi.fn(), setCurrentSessionId = vi.fn();
  render(<Sessions {...defaults} sessions={[session]} currentSessionId="saved-1"
    libraryRequested onCloseLibrary={onCloseLibrary} setCurrentSessionId={setCurrentSessionId}/>);
  expect(screen.getByRole('heading', { name: 'История размышлений' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Разговор о выборе' })).toBeInTheDocument();
  expect(screen.queryByText('Личное пространство')).not.toBeInTheDocument();
  // The selected saved session is already active, so the card correctly says "return".
  fireEvent.click(screen.getByRole('button', { name: 'Вернуться к разговору' }));
  expect(setCurrentSessionId).toHaveBeenCalledExactlyOnceWith('saved-1');
  expect(onCloseLibrary).toHaveBeenCalledOnce();
});

test('library navigation preserves an unsaved new-session draft and blocks accidental switch', () => {
  const session = { id: 'saved-1', title: 'Прошлый диалог', chatHistory: [
    { role: 'user', content: 'Старый вопрос' }
  ] };
  const setCurrentSessionId = vi.fn();
  render(<Sessions {...defaults} sessions={[session]} currentSessionId="new"
    setCurrentSessionId={setCurrentSessionId}/>);
  const input = screen.getByRole('textbox', { name: 'Сообщение для сеанса' });
  fireEvent.change(input, { target: { value: 'Не терять введённое сообщение' } });
  fireEvent.click(screen.getByRole('button', { name: 'Показать все сеансы' }));
  expect(screen.getByRole('heading', { name: 'История размышлений' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Открыть беседу' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Есть неотправленный текст');
  expect(setCurrentSessionId).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'К беседе' }));
  expect(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }))
    .toHaveValue('Не терять введённое сообщение');
});

test('opened chat contains a single owner-space label in global header, not a duplicate', () => {
  const session = { id: 'saved-1', title: 'Прошлый диалог', chatHistory: [] };
  render(<Sessions {...defaults} sessions={[session]} currentSessionId="saved-1"/>);
  expect(screen.queryByText('Личное пространство')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Показать все сеансы' })).toBeInTheDocument();
});

test('Journey focuses the actual saved turn in an existing owner session without AI calls', () => {
  const session={
    id:'saved-from-map', title:'Исходный сеанс',
    chatHistory:[
      { id:'u-map-1', role:'user', content:'Моя первоначальная мысль' },
      { id:'a-map-1', role:'assistant', content:'Ответ Reflect из прошлого' }
    ]
  };
  const { container }=render(<Sessions {...defaults}
    sessions={[session]} currentSessionId="saved-from-map"
    focusTurnId="a-map-1"/>);
  const target=container.querySelector('[data-reflect-turn-id="a-map-1"]');
  expect(target).toBeInTheDocument();
  expect(target).toHaveClass('reflect-chat-message--source-focus');
  expect(container.querySelector('[data-reflect-turn-id="u-map-1"]'))
    .not.toHaveClass('reflect-chat-message--source-focus');
  expect(mocks.ai).not.toHaveBeenCalled();
});


test('session updates scroll only the messages pane when an authored turn is appended', () => {
  const baseSession = {
    id: 'scroll-qa-1', title: 'Разговор',
    chatHistory: [{ id: 'user-one', role: 'user', content: 'Первый вопрос' }],
    recommendations: [], exercises: []
  };
  const props = { ...defaults, currentSessionId: 'scroll-qa-1' };
  const { container, rerender } = render(
    <Sessions {...props} sessions={[baseSession]} />
  );
  const pane = container.querySelector('.reflect-session-messages');
  expect(pane).toBeInTheDocument();
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 500 });
  pane.scrollTop = 7;

  // Rating a hypothesis changes the Firestore snapshot, not the turn list.
  rerender(<Sessions {...props} sessions={[{
    ...baseSession, hypothesisReviews: { 'assistant-one-0': { grade: 0 } }
  }]} />);
  expect(pane.scrollTop).toBe(7);

  // A new confirmed turn is the only event that advances the local viewport.
  rerender(<Sessions {...props} sessions={[{
    ...baseSession, chatHistory: [...baseSession.chatHistory, {
      id: 'assistant-one', role: 'assistant', content: 'Уточняющий вопрос'
    }]
  }]} />);
  expect(pane.scrollTop).toBe(500);
});

test('C1 session decision holds the owner fence and rejects stale completion after seal', async () => {
  const scope=createOwnerDeletionScope(defaults.userId);
  const session={id:'decision-session',title:'Сохранённый сеанс',chatHistory:[
    {id:'user-turn',role:'user',content:'Нужно начать'},
    {id:'assistant-turn',role:'assistant',content:'Предлагаю шаг',interaction:{
      version:'reflect.interaction.v1',stage:'synthesize',clarifyingQuestion:'',
      unknowns:[],insights:[],recommendationCandidates:[{
        title:'Начать с одного шага',rationale:'Проверяемый первый шаг',sourceRefs:['current-message']
      }]
    }}
  ]};
  let finish, check, drained=false, drain;
  vi.mocked(applyRecommendationDecision).mockImplementationOnce(args=>{
    check=args.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={defaults.userId}>
    <Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Сохранить идею'}));
  await waitFor(()=>expect(applyRecommendationDecision).toHaveBeenCalledOnce());
  expect(check).toEqual(expect.any(Function));
  await act(async()=>{drain=scope.sealAndDrain(defaults.userId).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({status:'saved'});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText('Идея сохранена.')).not.toBeInTheDocument();
});

test('C1 hypothesis review holds the owner fence and rejects stale completion after seal', async () => {
  const scope=createOwnerDeletionScope(defaults.userId);
  const session={id:'review-session',title:'Сохранённый сеанс',chatHistory:[
    {id:'user-turn',role:'user',content:'Нужно начать'},
    {id:'assistant-turn',role:'assistant',content:'Возможное объяснение',interaction:{
      version:'reflect.interaction.v1',stage:'clarify',clarifyingQuestion:'Что мешает?',
      unknowns:[],insights:['Возможно, мешает неопределённость'],recommendationCandidates:[]
    }}
  ]};
  let finish,check,drained=false,drain;
  vi.mocked(saveHypothesisReview).mockImplementationOnce(args=>{
    check=args.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={defaults.userId}>
    <Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Оценить гипотезу'}));
  fireEvent.click(screen.getByRole('button',{name:'Совсем мимо'}));
  fireEvent.change(screen.getByRole('textbox',{name:/Комментарий/}),
    {target:{value:'Не соответствует фактам'}});
  fireEvent.click(screen.getByRole('button',{name:'Сохранить оценку'}));
  await waitFor(()=>expect(saveHypothesisReview).toHaveBeenCalledOnce());
  expect(check).toEqual(expect.any(Function));
  expect(saveHypothesisReview).toHaveBeenCalledWith(expect.objectContaining({
    userId:defaults.userId,sessionId:session.id,assistantMessageId:'assistant-turn',
    hypothesisIndex:0,grade:0,comment:'Не соответствует фактам'
  }));
  await act(async()=>{drain=scope.sealAndDrain(defaults.userId).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({grade:0,comment:'Не соответствует фактам'});await drain;});
  expect(drained).toBe(true);
  expect(document.querySelector('.reflect-hypothesis-saved-grade')).toBeNull();
});

for(const scenario of ['default','opt-out','preference-error']){
 test('C1 ordinary composer '+scenario+' uses one exact route after durable append',async()=>{
  mocks.enabled=true;
  const policy={contextLevel:'deep',sessionContextEnabled:scenario!=='opt-out'};
  mocks.context.mockResolvedValue(policy);
  if(scenario==='preference-error') mocks.context.mockRejectedValue(Error('offline'));
  const session={id:'session-test',title:'Тестовая беседа',chatHistory:[
    {id:'user-prior-123456789',role:'user',content:'Старый вопрос'},
    {id:'assistant-prior-123456789',role:'assistant',content:'Старый ответ'}]};
  render(<Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>);
  const field=screen.getByRole('textbox',{name:'Сообщение для сеанса'});
  fireEvent.change(field,{target:{value:'Новые факты'}});
  fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
  if(scenario==='preference-error'){
   await waitFor(()=>expect(screen.getByText(/Не удалось подтвердить настройки контекста/)).toBeInTheDocument());
   expect(field).toHaveValue('Новые факты');expect(mocks.append).not.toHaveBeenCalled();
   expect(mocks.memory).not.toHaveBeenCalled();expect(mocks.ai).not.toHaveBeenCalled();return;
  }
  const contextual=scenario==='default';
  const called=contextual?mocks.memory:mocks.ai;
  await waitFor(()=>expect(called).toHaveBeenCalledOnce());
  expect(mocks.append).toHaveBeenCalledOnce();
  const turn=mocks.append.mock.calls[0][2];
  expect(turn.content).toBe('Новые факты');
  expect(turn.contextMode).toBe(contextual?'current-session':undefined);
  expect(mocks.append.mock.invocationCallOrder[0]).toBeLessThan(called.mock.invocationCallOrder[0]);
  if(contextual){
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.memory.mock.calls[0][0]).toEqual({sessionId:session.id,requestId:turn.id.slice(5),message:turn.content,currentSessionContext:true,contextLevel:'deep'});
  }else expect(mocks.memory).not.toHaveBeenCalled();
  await waitFor(()=>expect(screen.getByText(contextual?'Контекстный ответ':'Ответ без истории')).toBeInTheDocument());
  expect(mocks.append).toHaveBeenCalledOnce();
 });
}

test('A3 saved coverage is per reply, survives remount, and is not invented for older replies',()=>{
 const session={id:'coverage-session',title:'Проверка охвата',chatHistory:[
  {id:'user-old',role:'user',content:'Предыдущая реплика'},
  {id:'assistant-old',role:'assistant',content:'Старый ответ'},
  {id:'user-current',role:'user',content:'Новый вопрос',contextMode:'current-session'},
  {id:'assistant-current',role:'assistant',sourceTurnId:'user-current',content:'Ответ с охватом',
   contextCoverage:{availableTurns:2,omittedTurns:1,clippedTurns:1}},
  {id:'user-legacy',role:'user',content:'Другой вопрос',contextMode:'current-session'},
  {id:'assistant-legacy',role:'assistant',sourceTurnId:'user-legacy',content:'Ответ без метаданных'}]};
 const other={id:'other-session',title:'Другая беседа',chatHistory:[{id:'assistant-other',role:'assistant',content:'Другой ответ'}]};
 const props={...defaults,sessions:[session,other]};
 const label='Контекст: 1 из 2 предыдущих реплик · сокращено: 1 · пропущено: 1';
 const first=render(<Sessions {...props} currentSessionId={session.id}/>);
 expect(screen.getByText(label)).toBeInTheDocument();
 expect(screen.getByText('Охват предыдущих реплик не зафиксирован')).toBeInTheDocument();
 first.unmount();
 const second=render(<Sessions {...props} currentSessionId={session.id}/>);
 expect(screen.getByText(label)).toBeInTheDocument();
 second.rerender(<Sessions {...props} currentSessionId={other.id}/>);
 expect(screen.queryByText(label)).not.toBeInTheDocument();
 expect(screen.queryByText('Охват предыдущих реплик не зафиксирован')).not.toBeInTheDocument();
 expect(mocks.memory).not.toHaveBeenCalled();
});
test('A3 ordinary signed result displays returned coverage before listener readback',async()=>{
 mocks.enabled=true;
 const coverage={availableTurns:2,omittedTurns:0,clippedTurns:1};
 mocks.memory.mockResolvedValueOnce({response:'Ответ с охватом',persistedByServer:true,contextCoverage:coverage});
 const session={id:'session-test',title:'Тестовая беседа',chatHistory:[
  {id:'user-prior',role:'user',content:'Старый вопрос'},
  {id:'assistant-prior',role:'assistant',content:'Старый ответ'}]};
 render(<Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Новые факты'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
 expect(await screen.findByText('Контекст: 2 из 2 предыдущих реплик · сокращено: 1 · пропущено: 0')).toBeInTheDocument();
 expect(mocks.append).toHaveBeenCalledOnce();
 expect(mocks.memory).toHaveBeenCalledOnce();
});

test('A5 ordinary recovery sends one explicitly confirmed same-mode attempt without appending user turn',async()=>{
 mocks.enabled=true;
 mocks.status.mockResolvedValueOnce({status:'failed_before_provider',canRetry:true,billedPossible:false,settlement:'not-dispatched'});
 const source={id:'user-original-request-123456',role:'user',content:'Сохранённый вопрос',contextMode:'current-session'};
 const session={id:'session-test',title:'Контекстный повтор',chatHistory:[{id:'user-prior',role:'user',content:'Старый факт'},source]};
 const coverage={availableTurns:1,omittedTurns:0,clippedTurns:0};
 mocks.memory.mockResolvedValueOnce({response:'Восстановленный ответ',persistedByServer:true,contextCoverage:coverage});
 render(<Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>);
 fireEvent.click(screen.getByRole('button',{name:'Проверить статус бесплатно'}));
 const generate=await screen.findByRole('button',{name:'Сгенерировать ответ повторно'});
 expect(mocks.memory).not.toHaveBeenCalled();fireEvent.click(generate);
 expect(mocks.memory).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Подтверждаю новую генерацию'}));
 await waitFor(()=>expect(mocks.memory).toHaveBeenCalledOnce());
 const payload=mocks.memory.mock.calls[0][0];
 expect(payload).toMatchObject({sessionId:session.id,sourceTurnId:source.id,message:source.content,retryConfirmed:true,currentSessionContext:true,contextLevel:'deep'});
 expect(payload.requestId).not.toBe(source.id.slice(5));
 expect(mocks.ai).not.toHaveBeenCalled();expect(mocks.append).not.toHaveBeenCalled();
 expect(await screen.findByText('Восстановленный ответ')).toBeInTheDocument();
 expect(screen.getByText('Контекст: 1 из 1 предыдущих реплик · сокращено: 0 · пропущено: 0')).toBeInTheDocument();
});

for(const action of ['auto','keep','switch']){
 test('A6 '+action+' sends one committed turn without silently changing the session mode',async()=>{
  mocks.enabled=true;
  const session={id:'session-test',title:'Сеанс',interactionMode:action==='auto'?'auto':'coach',chatHistory:[
   {id:'user-prior',role:'user',content:'Предыдущая реплика'},
   {id:'assistant-prior',role:'assistant',content:'Предыдущий ответ'}]};
  render(<Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>);
  const field=screen.getByRole('textbox',{name:'Сообщение для сеанса'});
  const message='Просто хочу выговориться, без советов';
  fireEvent.change(field,{target:{value:message}});
  expect(mocks.append).not.toHaveBeenCalled();expect(mocks.memory).not.toHaveBeenCalled();
  if(action==='auto'){
   expect(screen.queryByRole('button',{name:'Сменить для ответа и отправить'})).not.toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
  }else{
   const button=screen.getByRole('button',{name:action==='switch'?'Сменить для ответа и отправить':'Оставить режим и отправить'});
   fireEvent.click(button);fireEvent.click(button);
  }
  await waitFor(()=>expect(mocks.memory).toHaveBeenCalledOnce());
  expect(mocks.append).toHaveBeenCalledOnce();expect(mocks.ai).not.toHaveBeenCalled();
  expect(mocks.append.mock.calls[0][2]).toMatchObject({content:message,interactionMode:action==='auto'?'auto':action==='switch'?'support':'coach'});
  expect(screen.getByRole('button',{name:'Режим AI этого сеанса'})).toHaveTextContent(action==='auto'?'Авто':'Коучинг');
  expect(field).toHaveValue('');
 });
}

for(const configured of [undefined,'coach']){
 test('A6 account Auto commits inherited new turn but explicit session selection wins '+configured,async()=>{
  mocks.enabled=true;
  mocks.context.mockResolvedValue({contextLevel:'deep',sessionContextEnabled:true,interactionMode:'auto'});
  const session={id:'session-test',title:'Сеанс',...(configured?{interactionMode:configured}:{}),chatHistory:[
   {id:'user-prior',role:'user',content:'Предыдущая реплика'},{id:'assistant-prior',role:'assistant',content:'Предыдущий ответ'}]};
  render(<Sessions {...defaults} sessions={[session]} currentSessionId={session.id}/>);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Режим AI этого сеанса'})).toHaveTextContent(configured?'Коучинг':'Авто · по умолчанию'));
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Обычная реплика'}});
  fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
  await waitFor(()=>expect(mocks.memory).toHaveBeenCalledOnce());
  expect(mocks.append.mock.calls[0][2].interactionMode).toBe(configured||'auto');
 });
}

test('A6 first inherited Auto turn commits once without converting the session to explicit Auto',async()=>{
 mocks.enabled=true;
 mocks.create.mockResolvedValueOnce({id:'session-test',title:'Новый сеанс'});
 mocks.context.mockResolvedValue({contextLevel:'deep',sessionContextEnabled:true,interactionMode:'auto'});
 render(<Sessions {...defaults}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Режим AI этого сеанса'})).toHaveTextContent('Авто · по умолчанию'));
 const field=screen.getByRole('textbox',{name:'Сообщение для сеанса'});
 fireEvent.change(field,{target:{value:'Первое размышление'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
 await waitFor(()=>expect(mocks.ai).toHaveBeenCalledOnce());
 expect(mocks.create).toHaveBeenCalledExactlyOnceWith(defaults.userId,
   expect.objectContaining({role:'user',content:'Первое размышление',interactionMode:'auto'}),'account');
 expect(mocks.ai.mock.calls[0][2]).toMatchObject({sessionId:'session-test',sourceTurnId:mocks.create.mock.calls[0][1].id});
 expect(mocks.append).not.toHaveBeenCalled();expect(mocks.memory).not.toHaveBeenCalled();
});
test('A6 fresh account preference failure leaves first-turn draft intact and never dispatches',async()=>{
 mocks.enabled=true;
 mocks.context.mockRejectedValue(Error('offline'));
 render(<Sessions {...defaults}/>);
 const field=screen.getByRole('textbox',{name:'Сообщение для сеанса'});
 fireEvent.change(field,{target:{value:'Сохранить мой черновик'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
 await screen.findByText(/Не удалось подтвердить настройки контекста/);
 expect(field).toHaveValue('Сохранить мой черновик');
 expect(mocks.create).not.toHaveBeenCalled();expect(mocks.ai).not.toHaveBeenCalled();
 expect(mocks.memory).not.toHaveBeenCalled();
});
