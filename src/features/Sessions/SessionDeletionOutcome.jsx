import React from 'react';
import { Info, ShieldCheck } from 'lucide-react';

const retentionLabels = {
  pending: 'Очередь очистки ожидает обработки.',
  complete: 'Очередь обработки завершила свой проход; это не доказывает полное физическое удаление всех производных данных.',
  attention: 'Очистка требует дополнительного внимания; автоматическое завершение не подтверждено.',
  'not-scheduled': 'Отдельная серверная очередь очистки этим способом не запускалась.'
};

const derivedLabels = {
  'fenced-unverified': 'Производные данные остаются закрыты защитным ограничением. Полное удаление не подтверждено.',
  'not-scheduled': 'Очистка производных данных не запускалась этим способом.'
};

export default function SessionDeletionOutcome({ outcome }) {
  if (!outcome || outcome.status !== 'revoked') return null;
  const retention = retentionLabels[outcome.retentionStatus];
  const derived = derivedLabels[outcome.derivedDataStatus];
  if (!retention || !derived || outcome.providerSettlement !== 'unverified') return null;

  return (
    <section className="reflect-session-deletion-outcome" role="status"
      aria-live="polite" aria-label="Результат удаления сеанса">
      <div className="reflect-session-deletion-outcome__heading">
        <ShieldCheck size={17} aria-hidden="true" />
        <strong>Удаление из библиотеки подтверждено</strong>
      </div>
      <p>{retention}</p>
      <p>{derived}</p>
      <p className="reflect-session-deletion-outcome__settlement">
        <Info size={14} aria-hidden="true" />
        Состояние возможного списания AI не проверено. Удаление сеанса не отменяет уже возникшее списание.
      </p>
    </section>
  );
}
