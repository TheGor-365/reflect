import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyRecommendationDecision } from '../Sessions/recommendationDecisions';
vi.mock('../Sessions/recommendationDecisions',()=>({applyRecommendationDecision:vi.fn()}));
import GoalSuggestions from './GoalSuggestions';

const sessions=[{
  id:'session-one',title:'Работа над MVP',chatHistory:[
    {id:'user-one',role:'user',
      content:'У меня десять дней до релиза. Нужен минимальный набор функций.'},
    {id:'assistant-one',role:'assistant',interaction:{
      version:'reflect.interaction.v2',stage:'synthesize',
      clarifyingQuestion:'',unknowns:[],insights:[],
      evidenceSummary:{completeCount:1,confirmedSlots:['situation'],
        missingSlots:['constraints'],disputedSlots:[]},
      recommendationCandidates:[{
        title:'Зафиксировать три функции MVP',
        rationale:'Ограниченный срок требует малого объёма',
        sourceRefs:['current-message']
      }]
    }}
  ]
}];
test('UX R2 goal suggestions recall recommendation and saved owner source on demand', () => {
  const onOpenSession=vi.fn();
  render(<GoalSuggestions sessions={sessions} onOpenSession={onOpenSession}/>);
  expect(screen.getByRole('heading', {name:'Предложения Reflect'}))
    .toBeInTheDocument();
  expect(screen.getByText('Зафиксировать три функции MVP'))
    .toBeInTheDocument();
  const detail=screen.getByRole('button', {name:'Вспомнить контекст предложения'});
  expect(detail).toHaveAttribute('aria-expanded','false');
  fireEvent.click(detail);
  expect(detail).toHaveAttribute('aria-expanded','true');
  expect(screen.getByText(/У меня десять дней до релиза/)).toBeInTheDocument();
  expect(screen.getByText(/Ограниченный срок требует малого объёма/))
    .toBeInTheDocument();
  const rows=document.getElementById(detail.getAttribute('aria-controls')).querySelectorAll('.reflect-detail-row');
  expect(rows).toHaveLength(3);
  for(const row of rows) {
    expect(row.firstElementChild.tagName.toLowerCase()).toBe('svg');
    expect(row.lastElementChild).toHaveClass('reflect-detail-row-content');
  }
  fireEvent.click(screen.getByRole('button', {name:/Просмотреть и подтвердить/}));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('session-one','assistant-one');
});

test('UX R2 legacy content never becomes a draft goal', () => {
  const {container}=render(<GoalSuggestions sessions={[{
    id:'legacy', chatHistory:[{role:'assistant',content:'Совет из обычного текста'}]
  }]}/>);
  expect(container).toBeEmptyDOMElement();
});

test('UX R7: goal suggestion has a single main bulb, details retain their provenance icons',()=>{
  const {container}=render(<GoalSuggestions sessions={sessions}/>);
  const section=container.querySelector('.reflect-goal-suggestions');
  expect(section.querySelector('header > svg')).toBeInTheDocument();
  expect(section.querySelector('.reflect-goal-suggestion-main > svg')).toBeNull();
  expect(screen.getByText('Зафиксировать три функции MVP')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Вспомнить контекст предложения'}))
    .toHaveAttribute('aria-expanded','false');
});

test('R139 mixed clarify plus recommendation never advertises direct Goal readiness', () => {
  const onOpenSession = vi.fn();
  const blocked = [{
    id: 'session-blocked', title: 'Демонстрация продукта',
    chatHistory: [
      { id: 'owner-blocked', role: 'user', content: 'Планирую ограниченное демо' },
      { id: 'assistant-blocked', role: 'assistant', interaction: {
        version: 'reflect.interaction.v1',
        stage: 'clarify',
        clarifyingQuestion: 'Каким будет достаточный результат?',
        unknowns: [], insights: [],
        recommendationCandidates: [{
          title: 'Зафиксировать границы демонстрации',
          rationale: 'Показать только готовые функции',
          sourceRefs: ['current-message']
        }]
      }}
    ]
  }];
  render(<GoalSuggestions sessions={blocked} onOpenSession={onOpenSession}/>);
  expect(screen.getByRole('heading', { name: 'Предложения Reflect' }))
    .toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Можно превратить в цель' }))
    .not.toBeInTheDocument();
  expect(screen.getByText('Зафиксировать границы демонстрации')).toBeInTheDocument();
  expect(screen.getByText(/Цель пока недоступна: Сначала ответьте на открытый уточняющий вопрос/))
    .toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Просмотреть и подтвердить/ }))
    .not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Открыть исходный диалог/ }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(
    'session-blocked', 'assistant-blocked'
  );
});

test('R139 unreviewed hypotheses are not falsely presented as an approvable Goal', () => {
  const withUnreviewed = [{
    ...sessions[0],
    chatHistory: sessions[0].chatHistory.map(turn =>
      turn.id === 'assistant-one'
        ? { ...turn, interaction: {
          ...turn.interaction, insights: ['Причина ещё не подтверждена']
        } }
        : turn)
  }];
  render(<GoalSuggestions sessions={withUnreviewed}/>);
  expect(screen.getByText(/Цель пока недоступна: Сначала оцените все гипотезы/))
    .toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Открыть исходный диалог/ }))
    .toBeInTheDocument();
});

test('R139 a saved decision moves out of pending Goals teaser', () => {
  const acceptedAsIdea = [{
    ...sessions[0],
    recommendationDecisions: {
      'r-assistant-one-0': { status: 'saved', assistantMessageId: 'assistant-one' }
    }
  }];
  const { container } = render(<GoalSuggestions sessions={acceptedAsIdea}/>);
  expect(container).toBeEmptyDOMElement();
});

test('R139 v2 missing or disputed evidence remains blocked in Goals', () => {
  for (const evidenceSummary of [undefined, { disputedSlots: ['situation'] }]) {
    const blocked = [{ ...sessions[0], chatHistory: sessions[0].chatHistory.map(turn =>
      turn.id === 'assistant-one' ? { ...turn, interaction: { ...turn.interaction, evidenceSummary } } : turn) }];
    const { unmount } = render(<GoalSuggestions sessions={blocked}/>);
    expect(screen.queryByRole('button', { name: /Просмотреть и подтвердить/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Открыть исходный диалог/ })).toBeInTheDocument();
    unmount();
  }
});


const generated={title:'Получить отзыв',purpose:'Проверить MVP',step:'Назначить встречу',criteria:'Получен письменный отзыв',dueDay:'',sourceRefs:['current-message']};
const generatedSessions=(patch={},decisions={})=>[{...sessions[0],recommendationDecisions:decisions,chatHistory:sessions[0].chatHistory.map(turn=>turn.role==='assistant'?{...turn,interaction:{...turn.interaction,goalCandidates:[generated],...patch}}:turn)}];
test('A6 Goals owns generated proposal preview and a single explicit linked save',async()=>{
  vi.mocked(applyRecommendationDecision).mockClear().mockResolvedValue({status:'accepted',goalId:'goal-one'});
  const onNewGoalId=vi.fn(()=> 'goal-one');
  render(<GoalSuggestions sessions={generatedSessions()} userId="owner-a" onNewGoalId={onNewGoalId}/>);
  expect(screen.getByText(generated.criteria,{exact:false})).toBeInTheDocument();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
  const create=screen.getByRole('button',{name:'Создать цель AI'});
  fireEvent.click(create);fireEvent.click(create);
  await waitFor(()=>expect(applyRecommendationDecision).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({userId:'owner-a',sessionId:'session-one',assistantMessageId:'assistant-one',candidateIndex:0,action:'goal',goalId:'goal-one',goalTitle:generated.title,goalPurpose:generated.purpose,goalStep:generated.step,goalCriteria:generated.criteria,goalDueDay:''})));
  expect(onNewGoalId).toHaveBeenCalledTimes(1);
});
test('A6 blocked or already accepted generated candidate cannot be saved again in Goals',()=>{
  const {rerender}=render(<GoalSuggestions sessions={generatedSessions({unknowns:['Неясное условие']})} userId="owner-a" onNewGoalId={()=> 'goal-one'}/>);
  expect(screen.queryByRole('button',{name:'Создать цель AI'})).not.toBeInTheDocument();
  rerender(<GoalSuggestions sessions={generatedSessions({}, {'r-assistant-one-0':{status:'accepted',goalId:'goal-one'}})} userId="owner-a" onNewGoalId={()=> 'goal-one'}/>);
  expect(screen.queryByRole('button',{name:'Создать цель AI'})).not.toBeInTheDocument();
});
test('A6 Goals can correct a model criterion in the optional prefilled manual editor',()=>{
  render(<GoalSuggestions sessions={generatedSessions()} userId="owner-a" onNewGoalId={()=> 'goal-one'}/>);
  fireEvent.click(screen.getByRole('button',{name:'Изменить цель вручную'}));
  expect(screen.getByRole('textbox',{name:'Название цели'})).toHaveValue(generated.title);
  expect(screen.getByRole('textbox',{name:'Как я пойму, что цель достигнута?'})).toHaveValue(generated.criteria);
  expect(screen.getByRole('textbox',{name:'Первый проверяемый шаг'})).toHaveValue(generated.step);
});


test('Goals polish uses structured rubrics, selected editor and final AI action without redundant prose',()=>{
  const {container}=render(<GoalSuggestions sessions={generatedSessions()} userId="owner-a" onNewGoalId={()=> 'goal-one'}/>);
  const trigger=screen.getByRole('button',{name:'Изменить цель вручную'});
  const create=screen.getByRole('button',{name:'Создать цель AI'});
  expect(create.parentElement.lastElementChild).toBe(create);
  expect(container.querySelectorAll('.reflect-goal-rubric')).toHaveLength(3);
  expect(screen.queryByText(/Будет сохранена после вашего действия|AI-цель · ожидает принятия|Цель появится только после подтверждения|Это предложение AI/)).not.toBeInTheDocument();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','true');
  expect(create).toBeDisabled();
  expect(container.querySelector('input[type="date"]')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Отмена'}));
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(create).not.toBeDisabled();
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

test('A6 goal proposal has independent source identity and verification never accepts it',async()=>{
 identityRead.mockReset().mockResolvedValue(verifiedSourceIdentity);
 vi.mocked(applyRecommendationDecision).mockClear();
 const original=generatedSessions()[0];
 const answer={...identityAnswer,interaction:original.chatHistory.find(t=>t.role==='assistant').interaction};
 const session={...original,ownerUid:'owner-a',chatHistory:[identityUser,answer]};
 render(<GoalSuggestions sessions={[session]} userId="owner-a" replyIdentityEnabled onNewGoalId={()=>'goal-one'}/>);
 expect(identityRead).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Исходный ответ · Reflect · Коучинг'}));
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await screen.findByRole('button',{name:'Исходный ответ · Reflect · Поддержка'});
 expect(identityRead).toHaveBeenCalledOnce();
 expect(applyRecommendationDecision).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'Создать цель AI'})).toBeInTheDocument();
});
