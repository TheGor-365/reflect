import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import OwnerDataRecovery from './OwnerDataRecovery';

const mocks = vi.hoisted(() => ({
  demo: vi.fn(), inspect: vi.fn(), restore: vi.fn()
}));
vi.mock('../../security/ownerDataRecovery', () => ({
  demoRecoveryAllowed: mocks.demo,
  inspectOwnerArchive: mocks.inspect,
  restoreMissingOwnerDocsInDemo: mocks.restore
}));
const inspection = {
  uid: 'synthetic-owner', namespace: 'reflect-8fdc8',
  total: 3, canRestore: true, hasProfile: true,
  counts: { sessions: 0, goals: 0, moods: 1, diaryNotes: 1 },
  documents: [{
    path: 'artifacts/reflect-8fdc8/users/synthetic-owner/diaryNotes/private',
    fields: { text: 'SECRET_SYNTHETIC_PRIVATE_ENTRY' }
  }]
};
const choose = () => fireEvent.change(
  screen.getByLabelText('Файл экспорта Reflect (JSON)'),
  { target: { files: [{
    name: 'synthetic.json', size: 512,
    text: async () => '{"format":"reflect-owner-data-export"}'
  }] } }
);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.demo.mockReturnValue(true);
  mocks.inspect.mockReturnValue(inspection);
  mocks.restore.mockResolvedValue({ created: 1, alreadyPresent: 2 });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

test('defaults to collapsed preview with no network read or data exposure', () => {
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  expect(screen.getByText('Проверить архив и восстановить тестовые записи'))
    .toBeInTheDocument();
  expect(mocks.inspect).not.toHaveBeenCalled();
  expect(mocks.restore).not.toHaveBeenCalled();
});

test('file selection only inspects locally; output contains counts, not private fields', async () => {
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  choose();
  await waitFor(() => expect(mocks.inspect).toHaveBeenCalledWith(
    expect.any(String), { uid: 'synthetic-owner' }
  ));
  expect(screen.getByText('Структура архива проверена')).toBeInTheDocument();
  expect(screen.getByText(/Документов: 3/)).toBeInTheDocument();
  expect(screen.queryByText('SECRET_SYNTHETIC_PRIVATE_ENTRY')).toBeNull();
  const schemaTrigger = screen.getByText('Совместимость данных со staging');
  const disclosure = schemaTrigger.closest('details');
  expect(disclosure).not.toHaveAttribute('open');
  fireEvent.click(schemaTrigger);
  expect(disclosure).toHaveAttribute('open');
  expect(screen.getByText(/Проверено документов: 1/)).toBeInTheDocument();
  expect(screen.queryByText('SECRET_SYNTHETIC_PRIVATE_ENTRY')).toBeNull();
  expect(mocks.restore).not.toHaveBeenCalled();
});

test('restore requires checkbox, exact typed phrase and deliberate browser confirmation', async () => {
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  choose();
  const button = await screen.findByRole('button', {
    name: 'Восстановить отсутствующие записи в тестовой среде'
  });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Введите ВОССТАНОВИТЬ для подтверждения'), {
    target: { value: 'не то слово' }
  });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Введите ВОССТАНОВИТЬ для подтверждения'), {
    target: { value: 'ВОССТАНОВИТЬ' }
  });
  window.confirm.mockReturnValueOnce(false);
  fireEvent.click(button);
  expect(mocks.restore).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.restore).toHaveBeenCalledOnce());
  expect(mocks.restore).toHaveBeenCalledWith(inspection, { uid: 'synthetic-owner' });
  expect(screen.getByRole('status')).toHaveTextContent('Создано отсутствующих документов: 1');
});

test('production can inspect but never exposes the write button', async () => {
  mocks.demo.mockReturnValue(false);
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  choose();
  await screen.findByText('Структура архива проверена');
  expect(screen.queryByRole('button', { name: /Восстановить отсутствующие записи/ }))
    .toBeNull();
  expect(screen.getByText(/В настоящем приложении восстановление отключено/))
    .toBeInTheDocument();
});

test('wrong-account archive shows error and makes no attempt to restore', async () => {
  mocks.inspect.mockImplementationOnce(() => {
    throw new Error('Файл принадлежит другому UID или пространству Reflect.');
  });
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  choose();
  expect(await screen.findByRole('alert')).toHaveTextContent('другому UID');
  expect(mocks.restore).not.toHaveBeenCalled();
});

test('R10 v2 memory archive can be inspected but never offers demo restore', async () => {
  mocks.inspect.mockReturnValueOnce({
    ...inspection, schemaVersion: 2, canRestore: false,
    counts: {
      ...inspection.counts, memoryTopics: 1, memoryEvents: 1,
      memoryProjections: 1
    },
    documents: [{
      path: 'artifacts/reflect-8fdc8/users/synthetic-owner/memoryEvents/event1',
      fields: { ownerId: 'synthetic-owner', eventId: 'event1',
        text: 'SECRET_SYNTHETIC_PRIVATE_MEMORY' }
    }]
  });
  render(<OwnerDataRecovery userId="synthetic-owner" />);
  choose();
  await screen.findByText('Структура архива проверена');
  expect(screen.getByText(/Темы памяти: 1/)).toBeInTheDocument();
  expect(screen.getByText(/Восстановление отключено/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Восстановить отсутствующие записи/ }))
    .toBeNull();
  expect(screen.queryByText('SECRET_SYNTHETIC_PRIVATE_MEMORY')).toBeNull();
  expect(mocks.restore).not.toHaveBeenCalled();
});


test('C1 confirmed restore holds the owner fence and suppresses stale completion after seal', async () => {
  const owner='synthetic-owner';
  const scope=createOwnerDeletionScope(owner);
  let finish,check,drain,drained=false;
  mocks.restore.mockImplementationOnce((_inspection,options)=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <OwnerDataRecovery userId={owner}/>
  </OwnerDeletionBoundary>);
  choose();
  const button=await screen.findByRole('button',{name:/Восстановить отсутствующие записи/});
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Введите ВОССТАНОВИТЬ для подтверждения'),
    {target:{value:'ВОССТАНОВИТЬ'}});
  fireEvent.click(button);
  await waitFor(()=>expect(mocks.restore).toHaveBeenCalledOnce());
  expect(mocks.restore).toHaveBeenCalledWith(inspection,{uid:owner,assertCurrent:expect.any(Function)});
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({created:1,alreadyPresent:2});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText(/Создано отсутствующих документов/)).not.toBeInTheDocument();
});
