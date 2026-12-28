import React from 'react';
import { render, screen } from '@testing-library/react';
import SessionDeletionOutcome from './SessionDeletionOutcome';

const base = {
  status: 'revoked',
  retentionStatus: 'pending',
  derivedDataStatus: 'fenced-unverified',
  providerSettlement: 'unverified'
};

test('reports library revocation separately from pending derived cleanup and settlement', () => {
  render(<SessionDeletionOutcome outcome={base}/>);
  expect(screen.getByRole('status', { name: 'Результат удаления сеанса' })).toBeInTheDocument();
  expect(screen.getByText('Удаление из библиотеки подтверждено')).toBeInTheDocument();
  expect(screen.getByText(/Очередь очистки ожидает обработки/)).toBeInTheDocument();
  expect(screen.getByText(/Производные данные остаются закрыты защитным ограничением/)).toBeInTheDocument();
  expect(screen.getByText(/Состояние возможного списания AI не проверено/)).toBeInTheDocument();
});

test('does not equate a completed queue pass with complete physical erasure', () => {
  render(<SessionDeletionOutcome outcome={{ ...base, retentionStatus: 'complete' }}/>);
  expect(screen.getByText(/не доказывает полное физическое удаление/)).toBeInTheDocument();
  expect(screen.getByText(/Полное удаление не подтверждено/)).toBeInTheDocument();
});

test('reports when the direct deletion path did not schedule server cleanup', () => {
  render(<SessionDeletionOutcome outcome={{
    ...base, retentionStatus: 'not-scheduled', derivedDataStatus: 'not-scheduled'
  }}/>);
  expect(screen.getByText(/серверная очередь очистки этим способом не запускалась/)).toBeInTheDocument();
  expect(screen.getByText(/Очистка производных данных не запускалась/)).toBeInTheDocument();
});

test('fails closed on unknown or incomplete disposition', () => {
  const { rerender } = render(<SessionDeletionOutcome outcome={{
    ...base, retentionStatus: 'unknown'
  }}/>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  rerender(<SessionDeletionOutcome outcome={{
    ...base, providerSettlement: 'settled'
  }}/>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
