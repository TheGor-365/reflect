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
���q�^