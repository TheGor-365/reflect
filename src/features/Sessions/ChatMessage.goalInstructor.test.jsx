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
 fireEvent.click(screen.getByRole('button',{name:'Открыть цель'}));
 expect(onOpenGoals).toHaveBeenCalledWith('g1');
});
