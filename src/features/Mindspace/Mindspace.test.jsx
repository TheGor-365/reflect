import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Mindspace from './Mindspace';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';
import { saveMindLink, removeMindLink, renameMindTopic, saveMindZone } from './mindspaceOperations';

vi.mock('./mindspaceOperations',()=>({
  saveMindLink:vi.fn(),removeMindLink:vi.fn(),renameMindTopic:vi.fn(),
  saveMindZone:vi.fn()
}));
const sessions=[
  {id:'s-1',title:'Работа и развитие',chatHistory:[]},
  {id:'s-2',title:'Отдых и ресурс',chatHistory:[]}
];
const goals=[{id:'goal-1',text:'Готовить MVP',sessionId:'s-1'}];
beforeEach(()=>{
  vi.clearAllMocks();
  saveMindLink.mockResolvedValue({id:'ml-session-s-2'});
  removeMindLink.mockResolvedValue(true);
  renameMindTopic.mockResolvedValue('Тема в карте');
  saveMindZone.mockResolvedValue({id:'professional',author:'user',status:'confirmed'});
});

describe('PRODUCT-05B Mindspace UI',()=>{
  it('shows real source nodes and no fabricated confirmed links',()=>{
    render(<Mindspace sessions={sessions} goals={goals}
      userId="synthetic-owner"/>);
    expect(screen.getByRole('heading',{name:'Mindspace'})).toBeInTheDocument();
    expect(screen.getByLabelText('Подтверждённые смысловые связи'))
      .toHaveTextContent('0');
    expect(screen.getByRole('region',{
      name:'Прокручиваемое смысловое пространство'
    })).toBeInTheDocument();
    expect(saveMindLink).not.toHaveBeenCalled();
  });
  it('requires source choice, second node and explicit confirmation before writes',async()=>{
    render(<Mindspace sessions={sessions} goals={goals}
      userId="synthetic-owner"/>);
    fireEvent.click(screen.getByRole('button',{
      name:/Тема: Работа и развитие/
    }));
    expect(saveMindLink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{
      name:/Связать с темой или целью/
    }));
    expect(screen.getByText(/Выберите вторую тему или цель/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/Тема: Отдых и ресурс/}));
    expect(screen.getByRole('region',{
      name:'Прокручиваемое смысловое пространство'
    })).toBeInTheDocument();
    expect(saveMindLink).not.toHaveBeenCalled();
    const relation=screen.getByRole('combobox',{name:'Тип смысловой связи'});
    fireEvent.click(relation);
    expect(document.querySelector('select')).toBeNull();
    fireEvent.click(screen.getByRole('option',{name:'Поддерживает'}));
    fireEvent.change(screen.getByRole('textbox',{name:/Почему вы видите связь/}),{
      target:{value:'Работа влияет на отдых'}
    });
    fireEvent.click(screen.getByRole('button',{name:'Подтвердить связь'}));
    await waitFor(()=>expect(saveMindLink).toHaveBeenCalledExactlyOnceWith({
      userId:'synthetic-owner',sourceSessionId:'s-1',
      targetKind:'session',targetId:'s-2',
      relation:'supports',note:'Работа влияет на отдых'
    }));
    expect(screen.getByText(/сохранена в вашей теме/)).toBeInTheDocument();
  });
  it('links a goal with real existing user source, never AI side effects',async()=>{
    render(<Mindspace sessions={sessions} goals={goals}
      userId="synthetic-owner"/>);
    fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
    fireEvent.click(screen.getByRole('button',{name:/Связать с темой или целью/}));
    fireEvent.click(screen.getByRole('button',{name:/Цель: Готовить MVP/}));
    fireEvent.click(screen.getByRole('button',{name:'Подтвердить связь'}));
    await waitFor(()=>expect(saveMindLink).toHaveBeenCalledWith(expect.objectContaining({
      targetKind:'goal',targetId:'goal-1'
    })));
  });
  it('retains changes for manual retry after a failed transaction',async()=>{
    saveMindLink.mockRejectedValueOnce(new Error('Не удалось связать'));
    render(<Mindspace sessions={sessions} goals={goals}
      userId="synthetic-owner"/>);
    fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
    fireEvent.click(screen.getByRole('button',{name:/Связать с темой или целью/}));
    fireEvent.click(screen.getByRole('button',{name:/Тема: Отдых и ресурс/}));
    const textbox=screen.getByRole('textbox',{name:/Почему вы видите связь/});
    fireEvent.change(textbox,{target:{value:'Мой личный смысл'}});
    fireEvent.click(screen.getByRole('button',{name:'Подтвердить связь'}));
    await waitFor(()=>expect(screen.getByRole('alert'))
      .toHaveTextContent('Не удалось связать'));
    expect(textbox).toHaveValue('Мой личный смысл');
    expect(saveMindLink).toHaveBeenCalledTimes(1);
  });
  it('requires secondary confirmation to delete a saved semantic link',async()=>{
    const stored=[
      {...sessions[0],mindLinks:[{
        id:'ml-session-s-2',targetKind:'session',targetId:'s-2',
        relation:'related',note:'Это мой вывод',
        author:'user',status:'confirmed'
      }]},sessions[1]
    ];
    render(<Mindspace sessions={stored} goals={goals}
      userId="synthetic-owner"/>);
    fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
    fireEvent.click(screen.getByRole('button',{name:/Перекликаются/}));
    fireEvent.click(screen.getByRole('button',{name:'Удалить связь'}));
    expect(removeMindLink).not.toHaveBeenCalled();
    expect(screen.getByText(/Удалить только эту связь/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Да, удалить связь'}));
    await waitFor(()=>expect(removeMindLink).toHaveBeenCalledExactlyOnceWith({
      userId:'synthetic-owner',sourceSessionId:'s-1',
      targetKind:'session',targetId:'s-2'
    }));
  });
  it('opens the exact sourced record, switches to accessible list and back',()=>{
    const onOpenSource=vi.fn();
    render(<Mindspace sessions={sessions} goals={goals}
      userId="synthetic-owner" onOpenSource={onOpenSource}/>);
    fireEvent.click(screen.getByRole('button',{name:'Список'}));
    expect(screen.getByRole('region',{
      name:'Список тем, целей и AI-идей'
    })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/Цель: Готовить MVP/}));
    fireEvent.click(screen.getByRole('button',{name:/Открыть источник/}));
    expect(onOpenSource).toHaveBeenCalledExactlyOnceWith({
      kind:'goal',goalId:'goal-1',sessionId:'s-1'
    });
    fireEvent.click(screen.getByRole('button',{name:'Карта'}));
    expect(screen.getByRole('region',{
      name:'Прокручиваемое смысловое пространство'
    })).toBeInTheDocument();
  });
  it('AI proposals are visually optional and never become confirmed link count',()=>{
    const withAi=[{...sessions[0],chatHistory:[{
      id:'assistant-99',role:'assistant',
      interaction:{version:'reflect.interaction.v1',
        recommendationCandidates:[{title:'Отдохнуть 10 минут',rationale:'Вариант'}]}
    }]},sessions[1]];
    render(<Mindspace sessions={withAi} goals={goals}
      userId="synthetic-owner"/>);
    expect(screen.getByRole('button',{name:/Идея AI: Отдохнуть 10 минут/}))
      .toBeInTheDocument();
    expect(screen.getByLabelText('Подтверждённые смысловые связи'))
      .toHaveTextContent('0');
    fireEvent.click(screen.getByRole('button',{name:/Идеи AI видны/}));
    expect(screen.queryByRole('button',{
      name:/Идея AI: Отдохнуть 10 минут/
    })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/Идеи AI скрыты/}));
    expect(screen.getByRole('button',{
      name:/Идея AI: Отдохнуть 10 минут/
    })).toBeInTheDocument();
  });
  it('shows honest empty state without synthetic psychological facts',()=>{
    render(<Mindspace sessions={[]} goals={[]}
      userId="synthetic-owner"/>);
    expect(screen.getByText(/Смыслы появятся из ваших записей/))
      .toBeInTheDocument();
    expect(screen.queryByText(/психологического роста: 100%/)).toBeNull();
  });
});

it('a map-only rename requires confirmation and never mutates the session transcript',async()=>{
  render(<Mindspace sessions={sessions} goals={goals}
    userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
  fireEvent.click(screen.getByRole('button',{name:/Изменить подпись на карте/}));
  expect(renameMindTopic).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox',{name:/Подпись темы на карте/}),{
    target:{value:'Работа и приоритеты'}
  });
  fireEvent.click(screen.getByRole('button',{name:'Сохранить подпись'}));
  await waitFor(()=>expect(renameMindTopic).toHaveBeenCalledExactlyOnceWith({
    userId:'synthetic-owner',sourceSessionId:'s-1',
    title:'Работа и приоритеты'
  }));
  expect(sessions[0].title).toBe('Работа и развитие');
});

test('P1: Mindspace zoom and semantic-only focus preserve source data',()=>{
  render(<Mindspace sessions={sessions} goals={goals} userId="synthetic-owner"/>);
  const scale=screen.getByLabelText('Масштаб Mindspace');
  expect(scale).toHaveTextContent('100%');
  fireEvent.click(screen.getByRole('button',{name:'Увеличить карту'}));
  expect(scale).toHaveTextContent('110%');
  fireEvent.click(screen.getByRole('button',{name:'Уменьшить карту'}));
  expect(scale).toHaveTextContent('100%');
  fireEvent.click(screen.getByRole('button',{name:'Цели видны'}));
  expect(screen.queryByRole('button',{name:/Цель: Готовить MVP/}))
    .not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Все темы'}));
  expect(screen.getByText('Под эти фильтры нет подтверждённых связей'))
    .toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Показать все узлы'}));
  expect(screen.getByRole('button',{name:/Цель: Готовить MVP/}))
    .toBeInTheDocument();
  expect(saveMindLink).not.toHaveBeenCalled();
});

test('UX R4 shows semantic map zones but no fabricated confirmed AI links', async()=>{
  render(<Mindspace sessions={sessions} goals={goals}
    userId="synthetic-owner"/>);
  expect(screen.getByText('Профессиональный рост')).toBeInTheDocument();
  expect(screen.getByText('Личное развитие')).toBeInTheDocument();
  expect(screen.getByLabelText('Подтверждённые смысловые связи'))
    .toHaveTextContent('0');
  expect(saveMindLink).not.toHaveBeenCalled();
  expect(saveMindZone).not.toHaveBeenCalled();
  const help=screen.getByRole('button',{name:'Как устроена карта смыслов'});
  expect(help).toHaveAttribute('aria-expanded','false');
  fireEvent.click(help);
  expect(screen.getByText(/не анализ личности/)).toBeInTheDocument();
});

test('UX R4 owner can override proposed topic position without modifying source text or links', async()=>{
  render(<Mindspace sessions={sessions} goals={goals}
    userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
  expect(screen.getByText(/Предложена по названию темы/)).toBeInTheDocument();
  const zone=screen.getByRole('combobox',{name:'Зона темы на карте'});
  fireEvent.click(zone);
  fireEvent.click(screen.getByRole('option',{name:'Анализ и решения'}));
  expect(saveMindZone).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Закрепить зону'}));
  await waitFor(()=>expect(saveMindZone).toHaveBeenCalledExactlyOnceWith({
    userId:'synthetic-owner',sourceSessionId:'s-1',zoneId:'analysis'
  }));
  expect(saveMindLink).not.toHaveBeenCalled();
});

function admittedMindspace(waiting=Promise.resolve(),records=sessions){
  const uid='synthetic-owner',scope=createOwnerDeletionScope(uid),rows=new Map();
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
  render(<OwnerDeletionBoundary scope={admission.workspaceScope} ownerUid={uid}>
    <Mindspace sessions={records} goals={goals} userId={uid}/>
  </OwnerDeletionBoundary>);
  return {locks,held:()=>held,intent:()=>recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true})};
}
const selectWork=()=>fireEvent.click(screen.getByRole('button',{name:/Тема: Работа и развитие/}));
const linkWork=()=>{
  selectWork();
  fireEvent.click(screen.getByRole('button',{name:/Связать с темой или целью/}));
  fireEvent.click(screen.getByRole('button',{name:/Тема: Отдых и ресурс/}));
  fireEvent.click(screen.getByRole('button',{name:'Подтвердить связь'}));
};
const renameWork=()=>{
  selectWork();
  fireEvent.click(screen.getByRole('button',{name:/Изменить подпись на карте/}));
  fireEvent.change(screen.getByRole('textbox',{name:/Подпись темы на карте/}),{target:{value:'Synthetic alias'}});
  fireEvent.click(screen.getByRole('button',{name:'Сохранить подпись'}));
};
const zoneWork=()=>{
  selectWork();
  fireEvent.click(screen.getByRole('combobox',{name:'Зона темы на карте'}));
  fireEvent.click(screen.getByRole('option',{name:'Анализ и решения'}));
  fireEvent.click(screen.getByRole('button',{name:'Закрепить зону'}));
};
const linkedSessions=[{...sessions[0],mindLinks:[{
  id:'ml-session-s-2',targetKind:'session',targetId:'s-2',relation:'related',
  note:'Synthetic',author:'user',status:'confirmed'
}]},sessions[1]];
const removeWork=()=>{
  selectWork();
  fireEvent.click(screen.getByRole('button',{name:/Перекликаются/}));
  fireEvent.click(screen.getByRole('button',{name:'Удалить связь'}));
  fireEvent.click(screen.getByRole('button',{name:'Да, удалить связь'}));
};
test.each([
  ['link',saveMindLink,linkWork,sessions],
  ['alias',renameMindTopic,renameWork,sessions],
  ['zone',saveMindZone,zoneWork,sessions],
  ['remove',removeMindLink,removeWork,linkedSessions]
])('C1 %s holds shared admission until actual returned promise settles',async(_name,op,action,records)=>{
  const tab=admittedMindspace(Promise.resolve(),records);
  let finish;
  op.mockImplementationOnce(args=>{
    expect(tab.held()).toBe(true);args.assertCurrent();
    return new Promise(r=>{finish=r;});
  });
  action();
  await waitFor(()=>expect(op).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  await act(async()=>finish(true));
  expect(tab.held()).toBe(false);
  expect(tab.locks.request).toHaveBeenCalledOnce();
});
test('C1 queued semantic link never dispatches after recovery intent',async()=>{
  let release;const tab=admittedMindspace(new Promise(r=>{release=r;}));
  linkWork();
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(saveMindLink).not.toHaveBeenCalled();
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

test('A6 selected Mindspace topic and proposal expose source without reading on selection or changing semantic links',async()=>{
 resetIdentity();
 render(<Mindspace sessions={[identitySession]} userId="synthetic-owner" replyIdentityEnabled/>);
 fireEvent.click(screen.getByRole('button',{name:/Тема: Синтетическая тема/}));
 expect(screen.getByText('Последний сохранённый ответ (не режим всего сеанса)')).toBeInTheDocument();
 expect(identityRead).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:/Идея AI: Проверить вариант/}));
 await verifyIdentity();
 expect(saveMindLink).not.toHaveBeenCalled();expect(renameMindTopic).not.toHaveBeenCalled();
});
