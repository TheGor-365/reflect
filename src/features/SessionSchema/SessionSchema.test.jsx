import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import SessionSchema from './SessionSchema';

const stamp = iso => ({
  toDate: () => new Date(iso),
  toMillis: () => Date.parse(iso)
});

test('empty state stays readable and does not create phantom events', () => {
  const { container } = render(<div className="reflect-app" data-theme="dark">
    <SessionSchema sessions={[]} goals={[]} />
  </div>);
  expect(screen.getByText(/Нет сохранённых сеансов/)).toBeInTheDocument();
  expect(container.querySelector('.bg-white')).not.toBeInTheDocument();
  expect(container.querySelector('.reflect-session-schema-empty')).toBeInTheDocument();
});

test('mixed timestamp formats sort safely and undated historic messages remain visible', () => {
  const session = {
    id: 's1', title: 'Понять свою следующую цель',
    chatHistory: [
      { id: 'late', role: 'assistant', content: 'Ответ в конце', timestamp: stamp('2026-11-10T14:20:00Z') },
      { id: 'early', role: 'user', content: 'Вопрос в начале', timestamp: new Date('2026-11-10T14:10:00Z') },
      { id: 'missing', role: 'user', content: 'Старый вопрос без даты' },
      { id: 'invalid', role: 'assistant', content: 'Ответ с ошибочной датой',
        timestamp: { toDate: () => { throw new Error('legacy corrupt timestamp'); } } }
    ]
  };
  const goals = [{ id: 'g1', sessionId: 's1', text: 'Проверить цель',
    createdAt: '2026-11-10T14:15:00Z' }];
  const onViewContent = vi.fn();
  const { container } = render(<div className="reflect-app" data-theme="dark">
    <SessionSchema sessions={[session]} goals={goals} onViewContent={onViewContent} />
  </div>);
  fireEvent.click(screen.getByRole('button', { name: 'Хронология' }));
  const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(5);
  expect(rows.map(row => row.textContent)).toEqual([
    expect.stringContaining('Вопрос в начале'),
    expect.stringContaining('Проверить цель'),
    expect.stringContaining('Ответ в конце'),
    expect.stringContaining('Старый вопрос без даты'),
    expect.stringContaining('Ответ с ошибочной датой')
  ]);
  expect(rows[3]).toHaveTextContent('Дата не указана');
  expect(rows[4]).toHaveTextContent('Дата не указана');
  expect(screen.getByRole('region', { name: 'Прокручиваемая хронология сеанса' }))
    .toHaveAttribute('tabindex', '0');
  expect(container.querySelector('.bg-white, .text-stone-800, .bg-stone-50')).not.toBeInTheDocument();
  expect(container.querySelector('.reflect-session-event-panel')).toBeInTheDocument();
});

test('long content opens full text by action and preserves original text', () => {
  const longText = 'Важное размышление '.repeat(12);
  const onViewContent = vi.fn();
  render(<SessionSchema sessions={[{
    id: 's1', title: 'Длинный сеанс',
    chatHistory: [{ role: 'assistant', content: longText, timestamp: stamp('2026-11-10T15:00:00Z') }]
  }]} goals={[]} onViewContent={onViewContent} />);
  fireEvent.click(screen.getByRole('button', { name: 'Хронология' }));
  fireEvent.click(screen.getByRole('button', { name: 'Читать далее' }));
  expect(onViewContent).toHaveBeenCalledExactlyOnceWith(longText);
});

test('UX R7: Journey retains navigation while redundant micro-copy is absent',()=>{
  render(<SessionSchema sessions={[{id:'r7',title:'Работа с услугами',
    chatHistory:[
      {id:'u1',role:'user',content:'Хочу первую заявку'},
      {id:'a1',role:'assistant',content:'Начнём с условий'}
    ]}]} goals={[]}/>);
  expect(screen.getByRole('heading',{name:'Схема сеансов'})).toBeInTheDocument();
  expect(screen.getByRole('heading',{name:'Карта пути'})).toBeInTheDocument();
  expect(screen.queryByText('Карта связанных событий и детальная хронология ваших сохранённых сеансов.'))
    .not.toBeInTheDocument();
  expect(screen.queryByText('Факты, не AI-оценка личности')).not.toBeInTheDocument();
  expect(screen.queryByText('От вопроса к решению и собственным действиям. Связи показываются только при наличии источника.'))
    .not.toBeInTheDocument();
  expect(screen.getByRole('combobox',{name:'Тема карты'})).toBeInTheDocument();
  expect(screen.getByRole('region',{name:'Интерактивная диаграмма связей'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Хронология'}));
  expect(screen.getByRole('table')).toBeInTheDocument();
});

const identityRead=vi.hoisted(()=>vi.fn());
vi.mock('../../api/reflectRailwayService',()=>({readRailwayReplyIdentity:identityRead}));
const identityUser={id:'user-source-1234567890',role:'user',content:'Синтетический вопрос'};
const identityAnswer={id:'assistant-source-1234567890',sourceTurnId:identityUser.id,role:'assistant',
 content:'Синтетический ответ',interactionMode:'coach',
 interaction:{version:'reflect.interaction.v1',recommendationCandidates:[{title:'Проверить вариант',rationale:'Исходная идея',sourceRefs:['current-message']}]}};
const identitySession={id:'identity-session',ownerUid:'synthetic-owner',title:'Синтетическая тема',chatHistory:[identityUser,identityAnswer]};
const actualIdentity={taskRole:'conversation',method:'support',selection:'inherited',
 model:'grok-4.3',promptVersion:'reflect.interaction.v1',effectiveSettings:{assistantRole:'mentor',
 responseTone:'supportive',responseDepth:'deep',empathyLevel:'high',addressForm:'ty',
 askClarifyingQuestions:true,recommendationsEnabled:false}};
function resetIdentity(){identityRead.mockReset().mockResolvedValue(actualIdentity);}
async function verifyIdentity(){
 fireEvent.click(screen.getByRole('button',{name:'Исходный ответ · Reflect · Коучинг'}));
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 await screen.findByRole('button',{name:'Исходный ответ · Reflect · Поддержка'});
 expect(identityRead).toHaveBeenCalledExactlyOnceWith(identitySession.id,identityAnswer,expect.objectContaining({expectedOwner:'synthetic-owner'}));
}

test('A6 chronology verifies exact stored assistant turn, not the preceding owner-authored question',async()=>{
 resetIdentity();
 render(<SessionSchema sessions={[identitySession]} userId="synthetic-owner" replyIdentityEnabled/>);
 fireEvent.click(screen.getByRole('button',{name:'Хронология'}));
 expect(identityRead).not.toHaveBeenCalled();
 await verifyIdentity();
 expect(screen.getByText('Синтетический вопрос')).toBeInTheDocument();
 expect(screen.getByText('Синтетический ответ')).toBeInTheDocument();
});
