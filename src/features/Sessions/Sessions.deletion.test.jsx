import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import Sessions from './Sessions';

const mocks = vi.hoisted(() => ({
  ai: vi.fn(), deleted: vi.fn(), save: vi.fn(), feedback: vi.fn()
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiRecoveryEnabled: false
}));
vi.mock('../../api/reflectAssistantService', () => ({
  AI_SESSION_ENABLED: true, getAnalysisFromAI: mocks.ai
}));
vi.mock('./sessionDeletion', () => ({
  deleteOwnerSession: mocks.deleted
}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle', save: mocks.save, clearFeedback: mocks.feedback
  })
}));
const EXISTING = {
  id: 'saved-eric-session', title: 'Нервничаю перед заказами',
  chatHistory: [{ id: 'user-1234567890123456', role: 'user',
    content: 'Боюсь начать заниматься фрилансом.' }],
  recommendations: [], exercises: []
};
function Harness({ libraryRequested = false, initial = EXISTING.id,
  goals = [], session = EXISTING }) {
  const [id, setId] = useState(initial);
  return <Sessions userId="eric-owner" profile={{ name: 'Eric' }}
    currentSessionId={id} setCurrentSessionId={setId}
    sessions={[session]} goals={goals}
    libraryRequested={libraryRequested}
    onStartNewSession={() => setId('new')}/>;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.deleted.mockResolvedValue({status:'revoked',retentionStatus:'pending',derivedDataStatus:'fenced-unverified',providerSettlement:'unverified'});
});
test('ellipsis opens session deletion without mutation; confirmed action deletes one owner path', async () => {
  render(<Harness/>);
  fireEvent.click(screen.getByRole('button', { name: 'Инструменты сеанса' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить сеанс' }));
  expect(screen.getByRole('alertdialog', { name: 'Удалить сеанс?' })).toBeInTheDocument();
  expect(mocks.deleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Удалить сеанс' }));
  await waitFor(() => expect(mocks.deleted)
    .toHaveBeenCalledExactlyOnceWith('eric-owner', 'saved-eric-session'));
  expect(mocks.ai).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Новый сеанс' }))
    .toBeInTheDocument());
  expect(screen.getByRole('status', { name: 'Результат удаления сеанса' })).toBeInTheDocument();
  expect(screen.getByText(/Очередь очистки ожидает обработки/)).toBeInTheDocument();
  expect(screen.getByText(/Состояние возможного списания AI не проверено/)).toBeInTheDocument();
});
test('library card exposes a quiet delete action and keeps linked goals', async () => {
  render(<Harness libraryRequested goals={[{
    id: 'g1', sessionId: EXISTING.id, title: 'Моя отдельная цель'
  }]}/>);
  fireEvent.click(screen.getByRole('button', {
    name: 'Удалить сеанс: Нервничаю перед заказами'
  }));
  expect(screen.getByText(/Связанные цели \(1\)/)).toBeInTheDocument();
  expect(mocks.deleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Оставить сеанс' }));
  expect(mocks.deleted).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});
test('library deletion displays the same authoritative cleanup disposition after the card disappears', async () => {
  render(<Harness libraryRequested/>);
  fireEvent.click(screen.getByRole('button', {
    name: 'Удалить сеанс: Нервничаю перед заказами'
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Удалить сеанс' }));
  expect(await screen.findByRole('status', {
    name: 'Результат удаления сеанса'
  })).toBeInTheDocument();
  expect(screen.getByText(/Производные данные остаются закрыты защитным ограничением/)).toBeInTheDocument();
  expect(mocks.ai).not.toHaveBeenCalled();
});

test.each([
  {
    label: 'ambiguous',
    details: {},
    expected: 'Не удалось подтвердить результат удаления. Проверьте список сеансов. Если сеанс ещё доступен, повторите удаление вручную.'
  },
  {
    label: 'rejected',
    details: {
      outcome: 'rejected',
      code: 'permission-denied'
    },
    expected: 'Нет разрешения на удаление сеанса.'
  },
  {
    label: 'not-sent',
    details: {
      outcome: 'not-sent'
    },
    expected: 'Запрос удаления не отправлен. Проверьте соединение и вход в аккаунт.'
  }
])('$label: preserves session and dialog without retry or private error disclosure', async ({
  details, expected
}) => {
  const error = Object.assign(
    new Error('PRIVATE_PERMISSION_DENIED'),
    details
  );

  mocks.deleted.mockRejectedValueOnce(error);

  render(<Harness/>);

  fireEvent.click(screen.getByRole('button', {
    name: 'Инструменты сеанса'
  }));

  fireEvent.click(screen.getByRole('menuitem', {
    name: 'Удалить сеанс'
  }));

  fireEvent.click(screen.getByRole('button', {
    name: 'Удалить сеанс'
  }));

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent.trim())
      .toBe(expected);
  });

  expect(screen.getByRole('alert').textContent)
    .not.toContain('PRIVATE_PERMISSION_DENIED');

  expect(screen.getByRole('alertdialog'))
    .toBeInTheDocument();

  expect(screen.getByText('Боюсь начать заниматься фрилансом.'))
    .toBeInTheDocument();

  expect(mocks.deleted)
    .toHaveBeenCalledExactlyOnceWith(
      'eric-owner',
      'saved-eric-session'
    );

  expect(mocks.ai).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', {
    name: 'Оставить сеанс'
  }));

  expect(screen.queryByRole('alertdialog'))
    .not.toBeInTheDocument();

  expect(screen.getByText('Боюсь начать заниматься фрилансом.'))
    .toBeInTheDocument();

  expect(mocks.deleted).toHaveBeenCalledTimes(1);
});

test('unsubmitted owner draft prevents destructive session deletion', () => {
  render(<Harness/>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }),
    { target: { value: 'Мой неотправленный черновик' } });
  fireEvent.click(screen.getByRole('button', { name: 'Инструменты сеанса' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить сеанс' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(mocks.deleted).not.toHaveBeenCalled();
});


test('R9.2.4C-D: archived session keeps tools but hides delete action', () => {
  render(<Harness session={{ ...EXISTING, archivedAt: { seconds: 1730000000 } }}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Инструменты сеанса' }));
  expect(screen.queryByRole('menuitem', { name: 'Удалить сеанс' })).not.toBeInTheDocument();
  expect(mocks.deleted).not.toHaveBeenCalled();
});

test('R9.2.4C-D: archive arriving while confirm dialog is open prevents deletion', () => {
  const { rerender } = render(<Harness/>);
  fireEvent.click(screen.getByRole('button', { name: 'Инструменты сеанса' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить сеанс' }));
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  rerender(<Harness session={{ ...EXISTING, archivedAt: { seconds: 1730000000 } }}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Удалить сеанс' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Сеанс перемещён в архив');
  expect(mocks.deleted).not.toHaveBeenCalled();
  expect(mocks.ai).not.toHaveBeenCalled();
});

test('C1 confirmed session delete holds owner fence and cannot report stale success after seal', async () => {
  const scope=createOwnerDeletionScope('eric-owner');
  let finish,check,drain,drained=false;
  mocks.deleted.mockImplementationOnce((_owner,_target,guard)=>{
    check=guard;check();return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid="eric-owner">
    <Harness/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Инструменты сеанса'}));
  fireEvent.click(screen.getByRole('menuitem',{name:'Удалить сеанс'}));
  expect(mocks.deleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Удалить сеанс'}));
  await waitFor(()=>expect(mocks.deleted).toHaveBeenCalledOnce());
  expect(mocks.deleted).toHaveBeenCalledWith('eric-owner',EXISTING.id,expect.any(Function));
  await act(async()=>{drain=scope.sealAndDrain('eric-owner').then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish(EXISTING.id);await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByRole('heading',{name:'Новый сеанс'})).not.toBeInTheDocument();
  expect(mocks.deleted).toHaveBeenCalledOnce();
  expect(mocks.ai).not.toHaveBeenCalled();
});
