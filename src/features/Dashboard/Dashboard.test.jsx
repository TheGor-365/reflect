import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Dashboard from './Dashboard';
import MobileDock from '../../components/layout/MobileDock';

const at=iso=>({seconds:Math.floor(Date.parse(iso)/1000)});
const nowMs=Date.parse('2026-11-13T10:00:00Z');
const sessions=[{
  id:'saved-session',title:'Настоящая тема',
  chatHistory:[],
  returnCheckIns:[{
    id:'visit1',author:'user',type:'return-check-in',
    text:'Вчера выполнил свой шаг',recordedAtClient:at('2026-11-12T12:00:00Z')
  }]
}];
const goals=[{
  id:'real-goal',text:'Выпустить MVP',
  status:'active',subItems:[{id:'step1',text:'Проверить форму',completed:false}]
}];

describe('PRODUCT-05 dashboard interaction',()=>{
  it('shows truthful goals and visit, opens exact goal without any AI call',()=>{
    const onOpenGoal=vi.fn(),onOpenSession=vi.fn();
    render(<Dashboard sessions={sessions} goals={goals}
      nowMs={nowMs} onOpenGoal={onOpenGoal} onOpenSession={onOpenSession}/>);
    expect(screen.queryByRole('heading',{name:'Главная'})).not.toBeInTheDocument();
    expect(screen.getByText('Выпустить MVP')).toBeInTheDocument();
    expect(screen.getByText(/Проверить форму/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/Открыть цель/}));
    expect(onOpenGoal).toHaveBeenCalledExactlyOnceWith('real-goal');
    fireEvent.click(screen.getByRole('button',{name:'Открыть сеанс'}));
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('saved-session');
    expect(screen.getByText(/время устройства/)).toBeInTheDocument();
  });
  it('7/30 period switch counts only dated user actions with no fake success',()=>{
    render(<Dashboard sessions={sessions} goals={goals}
      nowMs={nowMs} diaryNotes={[{
        id:'old-note',entries:[{
          text:'Написал месяц назад',createdAt:at('2026-10-22T10:00:00Z')
        }]
      }]}/>);
    expect(screen.getByRole('button',{name:'7 дней'}))
      .toHaveAttribute('aria-pressed','true');
    expect(screen.getByRole('img',{name:/Активность за 7 дней: 1/}))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'30 дней'}));
    expect(screen.getByRole('img',{name:/Активность за 30 дней: 2/}))
      .toBeInTheDocument();
    expect(screen.queryByText(/психологического роста 100%/)).not.toBeInTheDocument();
  });
  it('empty state gives a meaningful next action, not fake numbers',()=>{
    const onNewSession=vi.fn();
    render(<Dashboard sessions={[]} goals={[]} diaryNotes={[]}
      nowMs={nowMs} onNewSession={onNewSession}/>);
    expect(screen.getByText('Ваше пространство пока пусто')).toBeInTheDocument();
    expect(screen.queryByRole('img',{name:/Активность/})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Начать сеанс'}));
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });
  it('mobile dock includes the new Dashboard and retains existing destinations',()=>{
    const changeTab=vi.fn(),handleNewSession=vi.fn();
    render(<MobileDock activeTab="dashboard" currentSessionId={null}
      changeTab={changeTab} handleNewSession={handleNewSession}/>);
    expect(screen.getByRole('button',{name:'Главная'}))
      .toHaveAttribute('aria-current','page');
    fireEvent.click(screen.getByRole('button',{name:'Главная'}));
    expect(changeTab).toHaveBeenCalledWith('dashboard');
    expect(screen.getByRole('button',{name:'Дневник'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Схема'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Новый сеанс'}));
    expect(handleNewSession).toHaveBeenCalledTimes(1);
  });
});

it('opens the exact diary entry provenance rather than only the diary section',()=>{
  const onOpenDiaryNote=vi.fn();
  render(<Dashboard sessions={[]} goals={[]} nowMs={nowMs}
    diaryNotes={[{
      id:'real-note',title:'Личный журнал',entries:[
        {text:'Первая мысль',createdAt:at('2026-11-11T10:00:00Z')},
        {text:'Вторая мысль',createdAt:at('2026-11-12T10:00:00Z')}
      ]
    }]} onOpenDiaryNote={onOpenDiaryNote}/>);
  const buttons=screen.getAllByRole('button',{name:'Открыть запись'});
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  expect(onOpenDiaryNote).toHaveBeenCalledExactlyOnceWith({
    kind:'diaryNote',recordId:'real-note',entryIndex:1
  });
});

test('P1: pending AI recommendation changes dashboard without inventing a completed goal',()=>{
  const onOpenRecommendations=vi.fn();
  const ownerSessions=[{
    id:'product-topic',title:'Запуск продукта',
    chatHistory:[
      {id:'user-abc',role:'user',content:'Хочу выпустить первую версию',
        timestamp:at('2026-11-13T10:00:00Z')},
      {id:'assistant-def',role:'assistant',content:'Для MVP оставьте три основные функции',
        timestamp:at('2026-11-13T10:00:30Z'),
        interaction:{version:'reflect.interaction.v1',stage:'synthesize',
          recommendationCandidates:[{
            title:'Зафиксировать минимальный scope',
            rationale:'Проверить спрос без бесконечных доработок',
            sourceRefs:['current-message']
          }]
        }}
    ]
  }];
  render(<Dashboard sessions={ownerSessions} goals={[]}
    nowMs={nowMs} onOpenRecommendations={onOpenRecommendations}/>);
  expect(screen.getByRole('heading',{name:'Следующее решение'})).toBeInTheDocument();
  expect(screen.getByText(/Я предложил вам рассмотреть: Зафиксировать минимальный scope/)).toBeInTheDocument();
  expect(screen.queryByText(/Идея AI · ещё не цель/)).not.toBeInTheDocument();
  expect(screen.queryByText('Цель подтверждена')).not.toBeInTheDocument();
  expect(screen.getByText(/Тема:/)).toHaveTextContent('Запуск продукта');
  expect(screen.getByLabelText('Путь от гипотезы к цели')).toHaveTextContent('3. Проверка человеком');
  expect(screen.queryByText(/Модель получила только одно сообщение/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{
    name:'Проверить и обсудить предложение'
  }));
  expect(onOpenRecommendations).toHaveBeenCalledOnce();
});

test('P1: a decided recommendation disappears from the pending-decision panel',()=>{
  const ownerSessions=[{
    id:'product-topic',title:'Запуск продукта',chatHistory:[
      {id:'user-abc',role:'user',content:'Я готов запускать'},
      {id:'assistant-def',role:'assistant',content:'Определите scope',
        interaction:{version:'reflect.interaction.v1',
          recommendationCandidates:[{
            title:'Ограничить MVP',rationale:'Проверить спрос',
            sourceRefs:['current-message']
          }]}}
    ],
    recommendationDecisions:{
      'r-assistant-def-0':{status:'saved'}
    }
  }];
  render(<Dashboard sessions={ownerSessions} goals={[]} nowMs={nowMs}/>);
  expect(screen.queryByRole('heading',{name:'Следующее решение'}))
    .not.toBeInTheDocument();
});

test('UX R7: activity methodology and undated-step explanation stay collapsed and smoothly expand',()=>{
  render(<Dashboard nowMs={nowMs}
    sessions={[{id:'saved-undated',title:'Без времени',chatHistory:[
      {id:'u-undated',role:'user',content:'Продолжаю'}
    ]}]} goals={[{id:'g-activity',text:'Задача',status:'active',
      subItems:[
        {id:'st-1',text:'Первый шаг',completed:true},
        {id:'st-2',text:'Второй шаг',completed:true},
        {id:'st-3',text:'Третий шаг',completed:false}
      ]}]} diaryNotes={[]}/>);
  expect(screen.getByText('Нет событий с датой за 7 дней')).toBeInTheDocument();
  const toggle=screen.getByRole('button',{name:'Как считается активность'});
  expect(toggle).toHaveAttribute('aria-expanded','false');
  const panel=document.querySelector('.reflect-dashboard-activity-method .reflect-disclosure-content');
  expect(panel).toHaveAttribute('data-open','false');
  expect(panel).toHaveAttribute('aria-hidden','true');
  expect(panel).toHaveTextContent('Календарные дни UTC');
  expect(panel).toHaveTextContent('Отсутствие записей не является оценкой результата');
  expect(panel).toHaveTextContent('2 из 3 шагов');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded','true');
  expect(panel).toHaveAttribute('data-open','true');
  expect(panel).toHaveAttribute('aria-hidden','false');
  const labels=Array.from(panel.querySelectorAll('dt')).map(el=>el.textContent);
  expect(labels).toEqual(['Период и источники','Пустой период','Шаги за всё время']);
  fireEvent.click(screen.getByRole('button',{name:'30 дней'}));
  expect(screen.getByText('Нет событий с датой за 30 дней')).toBeInTheDocument();
  expect(panel).toHaveTextContent('последним 30 дням');
  fireEvent.click(toggle);
  expect(panel).toHaveAttribute('aria-hidden','true');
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

test('A6 dashboard proposal checks its own source only on explicit request',async()=>{
 resetIdentity();
 render(<Dashboard sessions={[identitySession]} userId="synthetic-owner" replyIdentityEnabled/>);
 expect(identityRead).not.toHaveBeenCalled();
 await verifyIdentity();
 expect(screen.getByText(/Сведения относятся к исходному ответу/)).toBeInTheDocument();
});

it('shows actual mood-only history without an empty-account claim or a mental-health score',()=>{
  render(<Dashboard nowMs={nowMs} moods={[
    {id:'mood-new',mood:'content',createdAt:at('2026-11-12T11:00:00Z')},
    {id:'mood-old',mood:'sad',createdAt:at('2026-10-22T12:00:00Z')}
  ]}/>);
  expect(screen.queryByText('Ваше пространство пока пусто')).not.toBeInTheDocument();
  expect(screen.getByText('Отметки настроения')).toHaveTextContent('1 Отметки настроения');
  expect(screen.getByRole('img',{name:/Активность за 7 дней: 1/})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'30 дней'}));
  expect(screen.getByText('Отметки настроения')).toHaveTextContent('2 Отметки настроения');
  expect(screen.getByRole('img',{name:/Активность за 30 дней: 2/})).toBeInTheDocument();
});

it('opens the exact saved return observation where an owner-scoped source handler exists',()=>{
  const onOpenReturn=vi.fn(),onOpenSession=vi.fn();
  render(<Dashboard sessions={sessions} nowMs={nowMs}
    onOpenReturn={onOpenReturn} onOpenSession={onOpenSession}/>);
  fireEvent.click(screen.getByRole('button',{name:'Открыть наблюдение'}));
  expect(onOpenReturn).toHaveBeenCalledExactlyOnceWith({
    kind:'return',sessionId:'saved-session',returnId:'visit1'
  });
  expect(onOpenSession).not.toHaveBeenCalled();
});
