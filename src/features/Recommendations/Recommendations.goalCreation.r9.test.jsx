import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Recommendations from './Recommendations';
import { applyRecommendationDecision } from '../Sessions/recommendationDecisions';

vi.mock('../Sessions/recommendationDecisions', () => ({
  applyRecommendationDecision: vi.fn()
}));

const baseInteraction = {
  version: 'reflect.interaction.v1', stage: 'synthesize',
  clarifyingQuestion: '', insights: [], unknowns: [],
  recommendationCandidates: [{
    title: 'Проверить MVP с клиентом',
    rationale: 'В сообщении есть конкретный нерешённый вопрос.',
    sourceRefs: ['current-message']
  }]
};
const makeSessions = (interaction = baseInteraction, decisions) => [{
  id: 'session-a', title: 'Подготовка релиза',
  ...(decisions ? { recommendationDecisions: decisions } : {}),
  chatHistory: [
    {id: 'user-a', role: 'user', content: 'Нужно проверить прототип'},
    {id: 'assistant-a', role: 'assistant', interaction}
  ]
}];
const props = {
  userId: 'owner-a',
  onNewGoalId: vi.fn(() => 'goal-local-1'),
  onOpenGoals: vi.fn()
};

beforeEach(() => vi.clearAllMocks());

function fillGoal() {
  fireEvent.change(screen.getByRole('textbox', {name: 'Название цели'}), {
    target: {value: 'Проверить MVP'}
  });
  fireEvent.change(screen.getByRole('textbox', {name: 'Первый проверяемый шаг'}), {
    target: {value: 'Назначить встречу с одним клиентом'}
  });
  fireEvent.change(screen.getByRole('textbox', {name: 'Как я пойму, что цель достигнута?'}), {
    target: {value: 'Получен документированный отзыв'}
  });
}

test('R9.2.2 does not persist a goal until all required inputs are explicitly confirmed', async () => {
  vi.mocked(applyRecommendationDecision).mockResolvedValue({status: 'accepted', goalId: 'goal-local-1'});
  render(<Recommendations sessions={makeSessions()} {...props}/>);
  fireEvent.click(screen.getByRole('button', {name: 'Превратить в цель'}));
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', {name: 'Подтвердить создание цели'});
  expect(confirm).toBeDisabled();
  fillGoal();
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText(/Цель подтверждена и связана/)).toBeInTheDocument());
  expect(applyRecommendationDecision).toHaveBeenCalledExactlyOnceWith({
    userId: 'owner-a', sessionId: 'session-a',
    assistantMessageId: 'assistant-a', candidateIndex: 0, action: 'goal',
    goalId: 'goal-local-1', goalTitle: 'Проверить MVP',
    goalPurpose: '', goalStep: 'Назначить встречу с одним клиентом',
    goalDueDay: '', goalCriteria: 'Получен документированный отзыв'
  });
  fireEvent.click(screen.getByRole('button', {name: 'Открыть цели'}));
  expect(props.onOpenGoals).toHaveBeenCalledExactlyOnceWith('goal-local-1');
});

test('R9.2.2 fails closed when hypothesis review is not confirmed', () => {
  render(<Recommendations {...props} sessions={makeSessions({
    ...baseInteraction, insights: ['Причина может быть в сроках']
  })}/>);
  expect(screen.getByRole('button', {name: 'Превратить в цель'})).toBeDisabled();
  expect(screen.getByText(/Сначала оцените все гипотезы/)).toBeInTheDocument();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
});

test('R9.2.2 preserves goal draft and document ID after ambiguous failure; no automatic repeat', async () => {
  vi.mocked(applyRecommendationDecision)
    .mockRejectedValueOnce(new Error('network-ambiguous'))
    .mockResolvedValueOnce({status: 'accepted', goalId: 'goal-local-1'});
  const onNewGoalId = vi.fn(() => 'goal-local-1');
  render(<Recommendations sessions={makeSessions()} {...props} onNewGoalId={onNewGoalId}/>);
  fireEvent.click(screen.getByRole('button', {name: 'Превратить в цель'}));
  fillGoal();
  fireEvent.click(screen.getByRole('button', {name: 'Подтвердить создание цели'}));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/не подтверждено/));
  expect(applyRecommendationDecision).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', {name: 'Название цели'})).toHaveValue('Проверить MVP');
  expect(screen.getByRole('textbox', {name: 'Первый проверяемый шаг'})).toHaveValue('Назначить встречу с одним клиентом');
  fireEvent.click(screen.getByRole('button', {name: 'Подтвердить создание цели'}));
  await waitFor(() => expect(screen.getByText(/Цель подтверждена и связана/)).toBeInTheDocument());
  expect(applyRecommendationDecision).toHaveBeenCalledTimes(2);
  expect(onNewGoalId).toHaveBeenCalledTimes(1);
  expect(vi.mocked(applyRecommendationDecision).mock.calls[0][0].goalId)
    .toBe(vi.mocked(applyRecommendationDecision).mock.calls[1][0].goalId);
});

test('R9.2.2 allows converting a previously saved suggestion', async () => {
  vi.mocked(applyRecommendationDecision).mockResolvedValue({status: 'accepted', goalId: 'goal-local-1'});
  render(<Recommendations {...props} sessions={makeSessions(baseInteraction, {
    'r-assistant-a-0': { status: 'saved' }
  })}/>);
  fireEvent.click(screen.getByRole('button', {name: 'Превратить в цель'}));
  fillGoal();
  fireEvent.click(screen.getByRole('button', {name: 'Подтвердить создание цели'}));
  await waitFor(() => expect(screen.getByText(/Цель подтверждена и связана/)).toBeInTheDocument());
  expect(applyRecommendationDecision).toHaveBeenCalledTimes(1);
});

test('R9.2.2 blocks goal generation without a valid owner or ID allocator', () => {
  render(<Recommendations sessions={makeSessions()} />);
  expect(screen.getByRole('button', {name: 'Превратить в цель'})).toBeDisabled();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
});


test('R139 B5 old and new proposals remain independent through review and explicit goal confirmation', async () => {
  const sessions = makeSessions({
    ...baseInteraction, stage: 'clarify',
    clarifyingQuestion: 'Какой результат достаточен?', unknowns: ['Критерий']
  }, { 'r-assistant-a-0': { status: 'saved' } });
  const session = sessions[0];
  session.chatHistory.push(
    { id: 'user-fresh', role: 'user', content: 'Достаточно одного письменного отзыва' },
    { id: 'assistant-fresh', role: 'assistant', interaction: {
      ...baseInteraction, version: 'reflect.interaction.v2',
      insights: ['Один отзыв достаточен'],
      evidenceSummary: { completeCount: 4,
        confirmedSlots: ['situation', 'desiredResult', 'circumstances', 'constraints'],
        missingSlots: [], disputedSlots: [] },
      recommendationCandidates: [{ title: 'Зафиксировать один отзыв',
        rationale: 'Владелец уточнил критерий.', sourceRefs: ['current-message'] }]
    } }
  );
  vi.mocked(applyRecommendationDecision).mockResolvedValue({ status: 'accepted', goalId: 'goal-local-1' });
  const { rerender } = render(<Recommendations sessions={sessions} {...props}/>);
  const card = title => within(screen.getByRole('heading', { name: title }).closest('li'));
  const oldCard = () => card('Проверить MVP с клиентом');
  const newCard = () => card('Зафиксировать один отзыв');
  expect(oldCard().getByRole('button', { name: 'Превратить в цель' })).toBeDisabled();
  expect(newCard().getByRole('button', { name: 'Превратить в цель' })).toBeDisabled();
  const reviewed = { ...session, hypothesisReviews: {
    'h-assistant-fresh-0': { assistantMessageId: 'assistant-fresh', hypothesisIndex: 0, grade: 3 }
  } };
  rerender(<Recommendations sessions={[reviewed]} {...props}/>);
  expect(oldCard().getByRole('button', { name: 'Превратить в цель' })).toBeDisabled();
  fireEvent.click(newCard().getByRole('button', { name: 'Превратить в цель' }));
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
  fillGoal();
  fireEvent.click(newCard().getByRole('button', { name: 'Подтвердить создание цели' }));
  await waitFor(() => expect(applyRecommendationDecision).toHaveBeenCalledTimes(1));
  expect(applyRecommendationDecision).toHaveBeenCalledWith(expect.objectContaining({
    userId: 'owner-a', sessionId: 'session-a', assistantMessageId: 'assistant-fresh',
    candidateIndex: 0, action: 'goal', goalId: 'goal-local-1'
  }));
  await waitFor(() => expect(screen.getByText(/Цель подтверждена и связана/)).toBeInTheDocument());
  expect(oldCard().getByRole('button', { name: 'Превратить в цель' })).toBeDisabled();
});


test('A6 inbox exposes exact saved unknowns without permitting goal creation', () => {
  render(<Recommendations {...props} sessions={makeSessions({
    ...baseInteraction, unknowns: ['Доступность перевода']
  })}/>);
  expect(screen.getByRole('list',{name:'Неизвестные обстоятельства Reflect'})).toHaveTextContent('Доступность перевода');
  expect(screen.getByRole('button',{name:'Превратить в цель'})).toBeDisabled();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
});


test('A6 manual goal form retains DOM and hides controls on cancel', () => {
  render(<Recommendations sessions={makeSessions()} {...props}/>);
  const trigger = screen.getByRole('button', {name: 'Превратить в цель'});
  expect(screen.queryByRole('textbox', {name: 'Название цели'})).not.toBeInTheDocument();
  fireEvent.click(trigger);
  const input = screen.getByRole('textbox', {name: 'Название цели'});
  const region = input.closest('.reflect-motion-region');
  expect(region).toHaveClass('is-open');
  fireEvent.click(screen.getByRole('button', {name: 'Отмена'}));
  expect(region).not.toHaveClass('is-open');
  expect(region).toHaveAttribute('aria-hidden', 'true');
  expect(region).toHaveAttribute('inert');
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  expect(screen.getByRole('textbox', {name: 'Название цели'})).toBe(input);
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
});

test('A6 persisted AI goal can be created directly without manual field entry', async () => {
  vi.mocked(applyRecommendationDecision).mockResolvedValue({status:'accepted',goalId:'goal-local-1'});
  const draft={title:'Проверить MVP',purpose:'Получить отзыв',step:'Назначить встречу',
    criteria:'Получен один письменный отзыв',dueDay:'',sourceRefs:['current-message']};
  render(<Recommendations sessions={makeSessions({...baseInteraction,goalCandidates:[draft]})} {...props}/>);
  expect(screen.getByText(draft.criteria,{exact:false})).toBeInTheDocument();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox',{name:'Название цели'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Создать цель AI'}));
  await waitFor(()=>expect(applyRecommendationDecision).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({action:'goal',goalTitle:draft.title,goalStep:draft.step,
      goalPurpose:draft.purpose,goalCriteria:draft.criteria,goalDueDay:''})));
});
test('A6 blocked source cannot be turned into an AI goal even with a complete stored draft',()=>{
  const draft={title:'Проверить MVP',purpose:'',step:'Назначить встречу',
    criteria:'Получен отзыв',dueDay:'',sourceRefs:['current-message']};
  render(<Recommendations sessions={makeSessions({...baseInteraction,
    unknowns:['Неясно условие'],goalCandidates:[draft]})} {...props}/>);
  expect(screen.queryByRole('button',{name:'Создать цель AI'})).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Изменить цель вручную'})).toBeDisabled();
  expect(applyRecommendationDecision).not.toHaveBeenCalled();
});
