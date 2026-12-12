import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import SessionLibrary from './SessionLibrary';

const sessions = [
  {
    id: 'session-b', title: 'Спокойствие и границы',
    createdAt: { toDate: () => new Date('2026-11-10T12:00:00Z') },
    chatHistory: [
      { role: 'user', content: 'Как не терять спокойствие?' },
      { role: 'assistant', content: 'Назовите одну доступную границу.' }
    ]
  },
  {
    id: 'session-a', title: 'Сеанс от 09.11.2026, 23:44:00',
    createdAt: { toDate: () => new Date('2026-11-09T21:44:00Z') },
    chatHistory: [{ role: 'user', content: 'План на неделю' }]
  }
];

test('saved sessions are visible, readable and source-specific with no synthetic returns', () => {
  const select = vi.fn(), journey = vi.fn(), create = vi.fn();
  const { container } = render(<SessionLibrary sessions={sessions}
    onSelectSession={select} onViewJourney={journey} onNewSession={create}/>);
  const cards = container.querySelectorAll('.reflect-session-library-card');
  expect(cards).toHaveLength(2);
  expect(within(cards[0]).getByRole('heading', { name: 'Спокойствие и границы' }))
    .toBeInTheDocument();
  expect(within(cards[0]).getByText('Как не терять спокойствие?')).toBeInTheDocument();
  expect(within(cards[0]).getByText('Назовите одну доступную границу.'))
    .toBeInTheDocument();
  expect(within(cards[1]).getByRole('heading', { name: 'План на неделю' })).toBeInTheDocument();
  expect(within(cards[1]).getByText('Без ответа Reflect')).toBeInTheDocument();
  expect(container).not.toHaveTextContent(/возвращени[йя]|прогресс в процентах/i);
  fireEvent.click(within(cards[0]).getByRole('button', { name: 'Открыть беседу' }));
  expect(select).toHaveBeenCalledExactlyOnceWith('session-b');
  fireEvent.click(within(cards[0]).getByRole('button', { name: 'Хронология: Спокойствие и границы' }));
  expect(journey).toHaveBeenCalledExactlyOnceWith('session-b');
  expect(create).not.toHaveBeenCalled();
});

test('local search and answer filter narrow results without network or AI calls', () => {
  const { container } = render(<SessionLibrary sessions={sessions}
    onSelectSession={vi.fn()} onNewSession={vi.fn()}/>);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по сохранённым сеансам' }),
    { target: { value: 'неделю' } });
  expect(container.querySelectorAll('.reflect-session-library-card')).toHaveLength(1);
  expect(screen.getByRole('heading', { name: 'План на неделю' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'С ответом Reflect' }));
  expect(screen.getByText(/Не найдено совпадений/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Все' }));
  expect(container.querySelectorAll('.reflect-session-library-card')).toHaveLength(1);
});

test('empty library offers a start action instead of a full-screen dead end', () => {
  const create = vi.fn();
  render(<SessionLibrary sessions={[]} onNewSession={create} />);
  expect(screen.getByRole('heading', { name: 'Здесь появится ваша история' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Начать новый сеанс/i }));
  expect(create).toHaveBeenCalledOnce();
});

test('existing active session can be reopened without creating a new thread', () => {
  const back = vi.fn(), select = vi.fn();
  render(<SessionLibrary sessions={[sessions[0]]} activeSessionId="session-b"
    onBackToConversation={back} onSelectSession={select} onNewSession={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button', { name: 'К беседе' }));
  expect(back).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Вернуться к разговору' }));
  expect(select).toHaveBeenCalledWith('session-b');
});


test('UX R8: delete is clearly available per card but does not execute without confirmation', () => {
  const requestDelete = vi.fn();
  render(<SessionLibrary sessions={sessions} onNewSession={vi.fn()}
    onSelectSession={vi.fn()} onDeleteSession={requestDelete}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Удалить сеанс: Спокойствие и границы' }));
  expect(requestDelete).toHaveBeenCalledExactlyOnceWith('session-b');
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

test('A6 library checks the last saved answer explicitly, never labels the whole mixed session',async()=>{
 resetIdentity();
 const oldUser={id:'user-source-9876543210',role:'user',content:'Старый вопрос'};
 const oldAnswer={...identityAnswer,id:'assistant-source-9876543210',sourceTurnId:oldUser.id,content:'Старый ответ',interactionMode:'analytic'};
 const mixed={...identitySession,chatHistory:[oldUser,oldAnswer,identityUser,identityAnswer]};
 const {container}=render(<SessionLibrary sessions={[mixed,{id:'no-reply',chatHistory:[identityUser]}]} userId="synthetic-owner" replyIdentityEnabled onSelectSession={vi.fn()} onNewSession={vi.fn()}/>);
 expect(container.querySelectorAll('.reflect-session-source-identity')).toHaveLength(1);
 expect(screen.getByText('Последний сохранённый ответ (не режим всего сеанса)')).toBeInTheDocument();
 expect(identityRead).not.toHaveBeenCalled();
 await verifyIdentity();
});
