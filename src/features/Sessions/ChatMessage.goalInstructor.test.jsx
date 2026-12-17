import React from 'react';
import { fireEvent,render,screen } from '@testing-library/react';
import ChatMessage from './ChatMessage';
const meta={version:'reflect.goal-review.v1',goalId:'g1',sourceAssistantMessageId:'a0'};
test('technical review command is a collapsed disclosure, not normal user dialogue',()=>{
 render(<ChatMessage message={{role:'user',id:'u1',goalReview:meta,content:'Технический запрос'}}/>);
 const trigger=screen.getByRole('button',{name:'Данные запроса'});
 expect(trigger).toHaveAttribute('aria-expanded','false');
 expect(document.getElementById(trigger.getAttribute('aria-controls'))).toHaveAttribute('aria-hidden','true');
 fireEvent.click(trigger);
 expect(trigger).toHaveAttribute('aria-expanded','true');
});
test('new saved instructor result has its own role and links to exact goal; historical response not relabeled',()=>{
 const onOpenGoals=vi.fn();
 const message={role:'assistant',id:'a1',sourceTurnId:'u1',content:'Проверить поступление'};
 const {rerender}=render(<ChatMessage message={message} goalReviewSource={meta} onOpenGoals={onOpenGoals}/>);
 expect(screen.getByText('Анализ цели Reflect')).toBeInTheDocument();
 expect(screen.queryByText('Инструктор цели')).not.toBeInTheDocument();
 rerender(<ChatMessage message={{...message,goalInstructorVersion:'reflect.goal-instructor.v1'}} goalReviewSource={meta} onOpenGoals={onOpenGoals}/>);
 expect(screen.getByText('Инструктор цели')).toBeInTheDocument();
 const result=screen.getByRole('button',{name:'Результат анализа'});
 expect(result).toHaveAttribute('aria-expanded','false');
 fireEvent.click(result);
 const detail=screen.getByText('Проверить поступление').closest('.reflect-detail-row');
 expect(detail.firstElementChild.tagName.toLowerCase()).toBe('svg');
 expect(detail.lastElementChild).toHaveClass('reflect-detail-row-content');
 fireEvent.click(result);
 expect(result).toHaveAttribute('aria-expanded','false');
 fireEvent.click(screen.getByRole('button',{name:'Открыть цель'}));
 expect(onOpenGoals).toHaveBeenCalledWith('g1');
});

test('reply identity displays saved explicit mode and never guesses inherited historical role',()=>{
 const message={role:'assistant',id:'a2',content:'Сохранённый ответ',interactionMode:'coach'};
 const {rerender}=render(<ChatMessage message={message}/>);
 const trigger=screen.getByRole('button',{name:'Reflect · Коучинг'});
 const panel=document.getElementById(trigger.getAttribute('aria-controls'));
 expect(panel).toHaveAttribute('aria-hidden','true');
 fireEvent.click(trigger);
 expect(panel).toHaveTextContent('Режим в сохранённом ответе: Коучинг');
 fireEvent.click(trigger);
 expect(panel).toHaveAttribute('aria-hidden','true');
 rerender(<ChatMessage message={{role:'assistant',id:'a3',content:'Исторический ответ'}}/>);
 expect(screen.getByRole('button',{name:'Reflect · режим не зафиксирован'})).toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Reflect · Коучинг'})).not.toBeInTheDocument();
});


test('verified mode and manner are separate from stored preference; no client field can self-attest',()=>{
 const message={role:'assistant',id:'a4',content:'Сохранённый ответ',interactionMode:'coach',
  executionIdentity:{method:'analytic'}};
 const identity={taskRole:'conversation',method:'support',selection:'inherited',model:'grok-4.3',
  promptVersion:'reflect.interaction.v1',effectiveSettings:{assistantRole:'mentor',responseTone:'supportive',
    responseDepth:'deep',empathyLevel:'high',addressForm:'ty',askClarifyingQuestions:true,recommendationsEnabled:false}};
 const onVerify=vi.fn();
 const {rerender}=render(<ChatMessage message={message} identityVerification={{state:'unchecked'}} onVerifyIdentity={onVerify}/>);
 fireEvent.click(screen.getByRole('button',{name:'Reflect · Коучинг'}));
 fireEvent.click(screen.getByRole('button',{name:'Проверить сведения об ответе'}));
 expect(onVerify).toHaveBeenCalledOnce();
 expect(screen.queryByText('Серверная запись подтверждена.')).not.toBeInTheDocument();
 rerender(<ChatMessage message={message} identityVerification={{state:'verified',identity}}/>);
 expect(screen.getByRole('button',{name:'Reflect · Поддержка'})).toHaveAttribute('aria-expanded','true');
 expect(screen.getByText('Серверная запись подтверждена.')).toBeInTheDocument();
 expect(screen.getByText('Манера: Наставник · тон: Поддержка')).toBeInTheDocument();
 expect(screen.getByText('Глубина: Подробно · эмпатия: Тёплая')).toBeInTheDocument();
 rerender(<ChatMessage message={message} identityVerification={{state:'unknown'}}/>);
 expect(screen.queryByText('Манера: Наставник · тон: Поддержка')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Reflect · Коучинг'})).toBeInTheDocument();
});

test('verified Auto shows actual method, bounded reason and candidates, not today’s configured mode',()=>{
 const identity={taskRole:'conversation',method:'support',selection:'auto',reasonCode:'listen-only',
  candidates:['support','companion'],model:'grok-4.3',promptVersion:'reflect.interaction.v1',
  effectiveSettings:{assistantRole:'companion',responseTone:'supportive',responseDepth:'balanced',
   empathyLevel:'balanced',addressForm:'vy',askClarifyingQuestions:true,recommendationsEnabled:false}};
 render(<ChatMessage message={{role:'assistant',id:'a5',content:'Ответ',interactionMode:'coach'}}
  identityVerification={{state:'verified',identity}}/>);
 fireEvent.click(screen.getByRole('button',{name:'Reflect · Авто · Поддержка'}));
 expect(screen.getByText('Выбор: автоматический режим')).toBeInTheDocument();
 expect(screen.getByText('Причина: Вы попросили выслушать без советов.')).toBeInTheDocument();
 expect(screen.getByText('Подходящие режимы: Поддержка · Собеседник')).toBeInTheDocument();
});
