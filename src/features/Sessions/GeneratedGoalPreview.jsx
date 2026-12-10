import React from 'react';

export default function GeneratedGoalPreview({draft}) {
  if (!draft) return null;
  return <div className="reflect-generated-goal" aria-label="Подготовленная цель Reflect AI">
    <strong>Цель, сформированная Reflect AI</strong>
    <p>{draft.title}</p>
    {draft.purpose && <p>{draft.purpose}</p>}
    <p><strong>Первый шаг:</strong> {draft.step}</p>
    <p><strong>Критерий результата:</strong> {draft.criteria}</p>
    {draft.dueDay && <p><strong>Срок:</strong> {draft.dueDay}</p>}
    <small>Будет сохранена после вашего действия. Результат ещё не достигнут.</small>
  </div>;
}
