import React from 'react';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import Recommendations from './Recommendations';

vi.mock('../Sessions/recommendationDecisions', () => ({
  applyRecommendationDecision: vi.fn()
}));

const structured = {
  version: 'reflect.interaction.v1', intent: 'plan', stage: 'synthesize',
  clarifyingQuestion: '', insights: [], unknowns: [], safetyFlags: [],
  recommendationCandidates: [{
    title: 'Назначить день публикации',
    rationale: 'Срок из текущей записи делает решение конкретным.',
    sourceRefs: ['current-message']
  }],
  goalCandidates: [], sourceRefs: ['current-message']
};
const sessions = [{
  id: 'saved-source', title: 'План публикации',
  chatHistory: [
    { id: 'user-1', role: 'user', content: 'Срок через неделю' },
    { id: 'assistant-1', role: 'assistant', content: 'Разберите срок', interaction: structured }
  ]
}];

test('saved structured recommendations immediately appear in separate section with source link', () => {
  const onOpenSession = vi.fn();
  render(<Recommendations sessions={sessions} onOpenSession={onOpenSession}/>);
  expect(screen.getByRole('heading', { name: 'Рекомендации', level: 2 })).toBeInTheDocument();
  expect(screen.getByText('Назначить день публикации')).toBeInTheDocument();
  expect(screen.getByText(/Ожидает вашего решения/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Обсудить или принять/ }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('saved-source', 'assistant-1');
});

test('legacy chatter is not misreported as user goals or AI recommendations', () => {
  render(<Recommendations sessions={[{
    id: 'synthetic', title: 'Бессмысленная запись',
    chatHistory: [{ role: 'assistant', content: 'Построй 10 целей без оснований' }]
  }]}/>);
  expect(screen.getByText('Пока нет рекомендаций')).toBeInTheDocument();
  expect(screen.queryByText('Построй 10 целей без оснований')).not.toBeInTheDocument();
});

test('UX R2: source detail is collapsed by default and restores exact saved user words', () => {
  const onOpenSession=vi.fn();
  render(<Recommendations sessions={sessions} onOpenSession={onOpenSession}/>);
  const trigger = screen.getByRole('button', { name: 'Источник и контекст' });
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(screen.getByText(/О рекомендациях/)).toBeInTheDocument();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','true');
  expect(screen.getByText(/Срок через неделю/)).toBeInTheDocument();
  expect(screen.getAllByText(/План публикации/).length).toBeGreaterThan(0);
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded','false');
});


test('R139 B4 keeps historical question visible without counting it as new', () => {
  const onOpenSession = vi.fn();
  const session = { id: 'r139-session', title: 'Уточнение', chatHistory: [
    { id: 'u1', role: 'user', content: 'План запуска' },
    { id: 'a1', role: 'assistant', interaction: {
      ...structured, stage: 'clarify', clarifyingQuestion: 'Какой срок?',
      recommendationCandidates: []
    } },
    { id: 'u2', role: 'user', content: 'Другая тема' }
  ] };
  render(<Recommendations sessions={[session]} onOpenSession={onOpenSession}/>);
  expect(screen.getByText('Диалог продолжен · ответ не подтверждён')).toBeInTheDocument();
  expect(screen.getByText('Какой срок?')).toBeInTheDocument();
  expect(screen.getByLabelText('Статистика рекомендаций')).toHaveTextContent('0 новых уточнений');
  fireEvent.click(screen.getByRole('button', { name: 'Ответить в сеансе' }));
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('r139-session', 'a1');
});


test('A6 groups by exact session identity, keeps related pending and historical items together and preserves source links', () => {
  const onOpenSession = vi.fn();
  const sessionA = {...sessions[0], title: 'Одинаковое название',
    chatHistory: [...sessions[0].chatHistory,
      {id:'u2',role:'user',content:'Следующий шаг'},
      {id:'a2',role:'assistant',interaction:{...structured, clarifyingQuestion:'Уточнить срок?',
        recommendationCandidates:[{...structured.recommendationCandidates[0], title:'Проверить оплату'}]}}],
    recommendationDecisions:{'r-a2-0':{status:'saved'}}};
  const sessionB = {id:'other-source',title:'Одинаковое название',chatHistory:[
    {id:'u3',role:'user',content:'Другая задача'},
    {id:'a3',role:'assistant',interaction:{...structured,recommendationCandidates:[
      {...structured.recommendationCandidates[0],title:'Другой план'}]}}]};
  render(<Recommendations sessions={[sessionA,sessionB]} onOpenSession={onOpenSession}/>);
  const groups = screen.getAllByRole('region',{name:'Одинаковое название'});
  expect(groups).toHaveLength(2);
  for (const group of groups) {
    expect(group).toHaveClass('reflect-diary-group');
    const headingMarker = group.querySelector(':scope > header > .reflect-diary-day-marker');
    expect(headingMarker).toHaveAttribute('aria-hidden', 'true');
    const cards = group.querySelectorAll('.reflect-inbox-card');
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card).toHaveClass('reflect-diary-event');
      expect(card.querySelector(':scope > .reflect-diary-event-marker')).toHaveAttribute('aria-hidden', 'true');
    }
  }
  const a = groups.find(group=>within(group).queryByText('Назначить день публикации'));
  const b = groups.find(group=>within(group).queryByText('Другой план'));
  expect(a).not.toBe(b);
  expect(within(a).getByText('Проверить оплату')).toBeInTheDocument();
  expect(within(a).getByText('Уточнить срок?')).toBeInTheDocument();
  expect(within(a).getByLabelText('Статистика сеанса')).toHaveTextContent('1 к рассмотрению');
  expect(within(a).getByLabelText('Статистика сеанса')).toHaveTextContent('1 новых уточнений');
  expect(within(a).getByLabelText('Статистика сеанса')).toHaveTextContent('1 в истории');
  expect(within(b).queryByText('Проверить оплату')).not.toBeInTheDocument();
  fireEvent.click(within(b).getByRole('button',{name:'Открыть сеанс'}));
  expect(onOpenSession).toHaveBeenLastCalledWith('other-source','a3');
  fireEvent.click(within(a).getByRole('button',{name:'Обсудить или принять'}));
  expect(onOpenSession).toHaveBeenLastCalledWith('saved-source','assistant-1');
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

test('A6 recommendations and clarification project exact source identity only on request',async()=>{
 identityRead.mockReset().mockResolvedValue(verifiedSourceIdentity);
 const answer={...identityAnswer,interaction:{...structured,clarifyingQuestion:'Уточните обстоятельства'}};
 const session={id:'s1',ownerUid:'owner',title:'Сеанс',chatHistory:[identityUser,answer]};
 const view=render(<Recommendations sessions={[session]} userId="owner" replyIdentityEnabled/>);
 expect(identityRead).not.toHaveBeenCalled();
 const triggers=screen.getAllByRole('button',{name:'Исходный ответ · Reflect · Коучинг'});
 expect(triggers).toHaveLength(2);
 fireEvent.click(triggers[0]);
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Исходный ответ · Reflect · Поддержка'})).toBeInTheDocument());
 expect(identityRead).toHaveBeenCalledExactlyOnceWith('s1',answer,expect.objectContaining({expectedOwner:'owner'}));
 expect(screen.getByText('Назначить день публикации')).toBeInTheDocument();
 view.rerender(<Recommendations sessions={[{...session,chatHistory:[identityUser,{...answer,sourceTurnId:'wrong'}]}]} userId="owner" replyIdentityEnabled/>);
 expect(screen.queryByRole('button',{name:'Исходный ответ · Reflect · Поддержка'})).not.toBeInTheDocument();
 expect(screen.getAllByText('Исходный ответ: сведения не подтверждены')).toHaveLength(2);
 expect(identityRead).toHaveBeenCalledOnce();
});
