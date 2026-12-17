import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import InteractionResult from './InteractionResult';

const base = {
  version: 'reflect.interaction.v1',
  clarifyingQuestion: 'Какой риск для вас допустим?',
  recommendationCandidates: [{
    title: 'Сравнить условия',
    rationale: 'Нет данных об обязанностях и стабильности.',
    sourceRefs: ['current-message']
  }],
  unknowns: ['Условия новой роли']
};

describe('InteractionResult', () => {
  it('shows a question, an attributed proposal and explicit compose actions', () => {
    const onCompose = vi.fn();
    render(<InteractionResult interaction={base} onCompose={onCompose} />);
    expect(screen.getByText('Какой риск для вас допустим?')).toBeTruthy();
    expect(screen.getByText('Предложение Reflect')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ответить в диалоге' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обсудить' }));
    expect(onCompose).toHaveBeenCalledTimes(2);
    expect(onCompose.mock.calls[0][0]).toBe('');
    expect(onCompose.mock.calls[1][0]).toMatch(/Сравнить условия/);
  });
  it('does not fabricate a proposal for a vent-only response', () => {
    render(<InteractionResult interaction={{
      version: base.version, clarifyingQuestion: '',
      recommendationCandidates: [], unknowns: []
    }}/>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/не ваша цель/)).toBeNull();
  });
});


it('M5c v2 renders literal current-owner quote, 2/4 categories and one targeted question', () => {
  const onFocusTurn = vi.fn();
  const onCompose = vi.fn();
  const v2 = {
    ...base, version: 'reflect.interaction.v2', stage: 'clarify',
    clarificationSlot: 'constraints', insights: [],
    evidenceClaims: [{
      quote: 'Хочу закончить MVP',
      sourceRef: 'current-message',
      sourceTurnId: 'user-synthetic-001',
      provenance: 'owner-stated-not-independently-verified'
    }],
    evidenceSummary: {
      confirmedSlots: ['situation','desiredResult'], disputedSlots: [],
      missingSlots: ['circumstances','constraints'], completeCount: 2
    }
  };
  render(<InteractionResult interaction={v2}
    onFocusTurn={onFocusTurn} onCompose={onCompose}/>);
  expect(screen.getByText('Хочу закончить MVP')).toBeInTheDocument();
  expect(screen.getByText(/подтверждено категорий/))
    .toHaveTextContent('2 из 4');
  expect(screen.getByText(/Требуют подтверждения/))
    .toHaveTextContent('Обстоятельства, Ограничения и условия');
  expect(screen.getByText(/Тема уточнения/))
    .toHaveTextContent('Ограничения и условия');
  expect(screen.getByText(/Это не независимая проверка/)).toBeInTheDocument();
  expect(screen.queryByText(/Контекст модели: 1 сообщение/))
    .not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', {
    name: 'Показать исходное сообщение'
  }));
  expect(onFocusTurn).toHaveBeenCalledExactlyOnceWith('user-synthetic-001');
  fireEvent.click(screen.getByRole('button', { name: 'Ответить в диалоге' }));
  expect(onCompose).toHaveBeenCalledOnce();
});

it('M5c v2 cannot silently display cross-owner or unknown-version structured claims', () => {
  const onFocusTurn = vi.fn();
  render(<InteractionResult interaction={{
    ...base, version: 'reflect.interaction.v2',
    evidenceClaims: [{
      quote: 'Чужой текст', sourceRef: 'previous-session',
      sourceTurnId: '../jack'
    }],
    evidenceSummary: { confirmedSlots: [], missingSlots: [], disputedSlots: [],
      completeCount: 0 }
  }} onFocusTurn={onFocusTurn}/>);
  expect(screen.queryByText('Чужой текст')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Показать исходное сообщение' }))
    .not.toBeInTheDocument();
  expect(onFocusTurn).not.toHaveBeenCalled();
});

it('M6a UI never exposes a goal while unresolved facts remain; preserves owner save option', () => {
  const onDecision = vi.fn();
  const interaction = {
    ...base, stage: 'synthesize', clarifyingQuestion: '',
    unknowns: ['Неизвестна стоимость'],
    insights: []
  };
  render(<InteractionResult interaction={interaction}
    messageId="assistant-m6a-1" isSaved onDecision={onDecision}/>);
  const goalButton = screen.getByRole('button', { name: 'Превратить в цель' });
  expect(goalButton).toBeDisabled();
  expect(screen.getByText(/Цель пока недоступна/))
    .toHaveTextContent('неизвестные обстоятельства');
  fireEvent.click(goalButton);
  expect(onDecision).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить идею' }));
  expect(onDecision).toHaveBeenCalledExactlyOnceWith(0, 'saved', {});
});

it('M6a UI allows one deliberate goal only after all owner feedback is source-matched', () => {
  const onDecision = vi.fn().mockResolvedValue({ status: 'accepted' });
  const interaction = {
    ...base, stage: 'synthesize', clarifyingQuestion: '',
    unknowns: [], insights: ['Возможно, вам нужен более короткий план']
  };
  const source = 'assistant-m6a-2';
  const review = {
    assistantMessageId: source, hypothesisIndex: 0, grade: 3, comment: ''
  };
  const props = {
    interaction, messageId: source, isSaved: true,
    onDecision, reviews: { [`h-${source}-0`]: review }
  };
  render(<InteractionResult {...props}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Превратить в цель' }));
  const confirm = screen.getByRole('button', { name: 'Подтвердить создание цели' });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Первый проверяемый шаг' }), {
    target: { value: 'Проверить короткий план на практике' }
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Как я пойму, что цель достигнута?' }), {
    target: { value: 'План выполнен и результат записан' }
  });
  expect(confirm).toBeEnabled();
  expect(onDecision).not.toHaveBeenCalled();
});


it('R139 B2 explains fresh synthesis without unlocking the original or sending automatically', () => {
  const onCompose = vi.fn();
  const onDecision = vi.fn();
  render(<InteractionResult interaction={{ ...base, stage: 'clarify', insights: [] }}
    messageId="assistant-r139" isSaved onCompose={onCompose} onDecision={onDecision}/>);
  expect(screen.getByText(/сформулировать новую рекомендацию/))
    .toHaveTextContent('не станет доступным для создания цели автоматически');
  expect(screen.getByRole('button', { name: 'Превратить в цель' })).toBeDisabled();
  expect(onCompose).not.toHaveBeenCalled();
  expect(onDecision).not.toHaveBeenCalled();
});


it('A6 shows exact saved unknowns and includes them in an editable clarification without unlocking goal', () => {
  const onCompose = vi.fn(), onDecision = vi.fn();
  render(<InteractionResult interaction={{ ...base, stage: 'synthesize', clarifyingQuestion: '',
    insights: [], unknowns: ['Доступность перевода', 'Согласованная сумма'] }}
    messageId="assistant-a6" isSaved onCompose={onCompose} onDecision={onDecision}/>);
  expect(screen.getByRole('region', {name:'Неизвестные обстоятельства Reflect'})).toHaveTextContent('Доступность перевода');
  expect(screen.getByText('Согласованная сумма')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Превратить в цель'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'Подготовить уточнение'}));
  expect(onCompose).toHaveBeenCalledTimes(1);
  expect(onCompose.mock.calls[0][0]).toContain('«Доступность перевода»');
  expect(onCompose.mock.calls[0][0]).toContain('«Согласованная сумма»');
  expect(onCompose.mock.calls[0][0]).toMatch(/Мой ответ и исправления: $/);
  expect(onDecision).not.toHaveBeenCalled();
});

it('A6 session points to the Goals workspace rather than creating a generated goal in chat',()=>{
  const onDecision=vi.fn(), onOpenGoals=vi.fn();
  const draft={title:'Сравнить условия',purpose:'',step:'Записать условия',
    criteria:'Получено два сравнимых предложения',dueDay:'',sourceRefs:['current-message']};
  render(<InteractionResult messageId="assistant-a" isSaved onDecision={onDecision} onOpenGoals={onOpenGoals}
    interaction={{...base,stage:'synthesize',clarifyingQuestion:'',unknowns:[],insights:[],goalCandidates:[draft]}}/>);
  expect(screen.queryByRole('button',{name:'Создать цель AI'})).not.toBeInTheDocument();
  expect(screen.queryByText(draft.criteria,{exact:false})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Перейти в цели'}));
  expect(onOpenGoals).toHaveBeenCalledExactlyOnceWith(null);
  expect(onDecision).not.toHaveBeenCalled();
});
