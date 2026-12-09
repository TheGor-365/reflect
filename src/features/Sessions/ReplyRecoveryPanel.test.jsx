import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import ReplyRecoveryPanel from './ReplyRecoveryPanel';

const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../api/reflectRailwayService', () => ({
  readRailwayTurnStatus: mocks.status
}));
const turn = { id: 'user-original-1234567890', role: 'user',
  content: 'Нужен конкретный план запуска приложения.' };
const renderPanel = onRetry => render(
  <ReplyRecoveryPanel userId="synthetic-owner" sessionId="owner-session-1" turn={turn}
    onRetry={onRetry} />
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue({
    status: 'failed_after_provider', billedPossible: true, canRetry: true
  });
});

test('free receipt check exposes only safe error class, never private provider detail', async () => {
  mocks.status.mockResolvedValueOnce({
    status: 'failed_after_provider', billedPossible: true, canRetry: true,
    errorCode: 'invalid-provider-response'
  });
  renderPanel(vi.fn());
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByRole('note')).toHaveTextContent(
    'Ответ провайдера не прошёл проверку структуры Reflect.'
  ));
  expect(screen.getByRole('note')).not.toHaveTextContent('invalid-provider-response');
  expect(screen.getByRole('note')).not.toHaveTextContent('PRIVATE');
  expect(screen.getByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .toBeInTheDocument();
});

test('unrecognized receipt metadata is not rendered as a diagnostic message', async () => {
  mocks.status.mockResolvedValueOnce({
    status: 'failed_after_provider', billedPossible: true, canRetry: false,
    errorCode: 'SECRET_SESSION_DATA'
  });
  renderPanel(vi.fn());
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByText(/Запрос мог быть оплачен/))
    .toBeInTheDocument());
  expect(screen.queryByText(/SECRET_SESSION_DATA/)).not.toBeInTheDocument();
  expect(screen.queryByRole('note')).not.toBeInTheDocument();
});

test('status is free, NO implicit provider call; retry needs two explicit actions', async () => {
  const retry = vi.fn().mockResolvedValue(true);
  renderPanel(retry);
  expect(mocks.status).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(mocks.status).toHaveBeenCalledExactlyOnceWith(
    'owner-session-1', turn.id, {expectedOwner:'synthetic-owner',assertCurrent:expect.any(Function)}
  ));
  expect(screen.getByText(/Запрос мог быть оплачен/)).toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать ответ повторно' }));
  expect(screen.getByText(/Новая генерация может быть платной/)).toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать ответ повторно' }));
  fireEvent.click(screen.getByRole('button', { name: 'Подтверждаю новую генерацию' }));
  await waitFor(() => expect(retry).toHaveBeenCalledExactlyOnceWith(turn));
});

test('unknown in-flight attempt blocks resending but status check remains available', async () => {
  mocks.status.mockResolvedValueOnce({
    status: 'provider_pending', billedPossible: true, canRetry: false
  });
  const retry = vi.fn();
  renderPanel(retry);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByText(/ещё выполняется/)).toBeInTheDocument());
  expect(screen.queryByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .not.toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
});

test('old user turn without receipt is treated as possibly paid, not free', async () => {
  mocks.status.mockResolvedValueOnce({
    status: 'not_tracked', billedPossible: true, canRetry: true
  });
  renderPanel(vi.fn());
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByText(/нет серверной квитанции/))
    .toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .toBeInTheDocument();
});

test('failed status check never triggers provider and does not leak private SDK errors', async () => {
  mocks.status.mockRejectedValueOnce(new Error('PRIVATE_FIRESTORE_REPLY'));
  const retry = vi.fn();
  renderPanel(retry);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
    'Нового запроса к Grok не было'
  ));
  expect(screen.getByRole('alert').textContent).not.toContain('PRIVATE_FIRESTORE_REPLY');
  expect(retry).not.toHaveBeenCalled();
});

test.each([
  ['xai-response-incomplete', 'не завершил ответ'],
  ['xai-envelope-invalid', 'служебная структура'],
  ['xai-interaction-invalid', 'нарушает правила структуры Reflect'],
  ['xai-transport-invalid', 'корректным JSON-ответом']
])('safe errorCode %s appears only after owner requests status', async (code, text) => {
  mocks.status.mockResolvedValueOnce({
    status: 'failed_after_provider', billedPossible: true, canRetry: true,
    errorCode: code
  });
  renderPanel(vi.fn());
  expect(screen.queryByRole('note')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByRole('note')).toHaveTextContent(text));
  expect(screen.getByRole('note')).not.toHaveTextContent(code);
});

test('history-assisted owner turn has free status but no legacy contextless retry', async () => {
  const retry = vi.fn();
  render(<ReplyRecoveryPanel userId="synthetic-owner" sessionId="owner-session-1"
    turn={{ ...turn, contextMode: 'consented-session' }}
    onRetry={retry} allowRetry={false}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
  expect(screen.getByText(/Его нельзя повторить без/))
    .toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Подтверждаю новую генерацию' }))
    .not.toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
});

test('collapsed R8 recovery is discoverable without sending any provider request', () => {
  renderPanel(vi.fn());
  expect(screen.getByText('Проверить статус ответа')).toBeInTheDocument();
  expect(screen.queryByText('Ответ Reflect не получен')).not.toBeInTheDocument();
  expect(screen.getByText('Ваше сообщение сохранено.')).toBeInTheDocument();
  const check = screen.getByRole('button', { name: 'Проверить статус бесплатно' });
  expect(check).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .not.toBeInTheDocument();
  expect(mocks.status).not.toHaveBeenCalled();
});

test('expired entitlement explains denial without offering a billable action', async () => {
  mocks.status.mockRejectedValueOnce(new Error('permission-denied'));
  const onRetry = vi.fn();
  renderPanel(onRetry);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить статус бесплатно' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
    'Доступ к Grok ограничен'
  ));
  expect(onRetry).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Сгенерировать ответ повторно' }))
    .not.toBeInTheDocument();
});

test('confirmed failure shows failure headline, pending and unverified do not', async () => {
  mocks.status.mockResolvedValueOnce({
    status: 'provider_pending', billedPossible: true, canRetry: false
  });
  const {unmount} = renderPanel(vi.fn());
  fireEvent.click(screen.getByRole('button', {name:'Проверить статус бесплатно'}));
  await waitFor(() => expect(screen.getByText('Reflect обрабатывает сообщение')).toBeInTheDocument());
  expect(screen.queryByText('Ответ Reflect не получен')).not.toBeInTheDocument();
  unmount();
  mocks.status.mockResolvedValueOnce({
    status: 'failed_after_provider', billedPossible: true, canRetry: false
  });
  renderPanel(vi.fn());
  fireEvent.click(screen.getByRole('button', {name:'Проверить статус бесплатно'}));
  await waitFor(() => expect(screen.getByText('Ответ Reflect не получен')).toBeInTheDocument());
});


test('C1 free status holds owner fence and cannot authorize paid retry after seal',async()=>{
  const owner='synthetic-owner',scope=createOwnerDeletionScope(owner),retry=vi.fn();
  let finish,check,drain,drained=false;
  mocks.status.mockImplementationOnce((_session,_turn,options)=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <ReplyRecoveryPanel userId={owner} sessionId="owner-session-1" turn={turn} onRetry={retry}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить статус бесплатно'}));
  await waitFor(()=>expect(mocks.status).toHaveBeenCalledOnce());
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({status:'failed_after_provider',billedPossible:true,canRetry:true});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByRole('button',{name:'Сгенерировать ответ повторно'})).not.toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
});
test('C1 receipt from prior turn cannot authorize retry in a changed binding',async()=>{
  let finish;
  mocks.status.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const retry=vi.fn();
  const view=render(<ReplyRecoveryPanel userId="synthetic-owner" sessionId="owner-session-1" turn={turn} onRetry={retry}/>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить статус бесплатно'}));
  await waitFor(()=>expect(mocks.status).toHaveBeenCalledOnce());
  view.rerender(<ReplyRecoveryPanel userId="synthetic-owner" sessionId="owner-session-2" turn={turn} onRetry={retry}/>);
  await act(async()=>{finish({status:'failed_after_provider',billedPossible:true,canRetry:true});});
  expect(screen.queryByRole('button',{name:'Сгенерировать ответ повторно'})).not.toBeInTheDocument();
  expect(retry).not.toHaveBeenCalled();
});

test('A4 free recovery diagnosis shows local financial constraint without sending again',async()=>{
 mocks.status.mockResolvedValueOnce({status:'failed_before_provider',billedPossible:false,
   canRetry:false,errorCode:'reflect-budget-limit'});
 const retry=vi.fn();renderPanel(retry);
 fireEvent.click(screen.getByRole('button',{name:'Проверить статус бесплатно'}));
 await waitFor(()=>expect(screen.getByRole('note')).toHaveTextContent('Финансовый лимит Reflect'));
 expect(retry).not.toHaveBeenCalled();expect(mocks.status).toHaveBeenCalledOnce();
});

test('A5 unknown settlement displays blocked recovery without paid invocation',async()=>{
 mocks.status.mockResolvedValueOnce({status:'outcome_unknown',billedPossible:true,canRetry:false,settlement:'unknown'});
 const retry=vi.fn();renderPanel(retry);
 fireEvent.click(screen.getByRole('button',{name:'Проверить статус бесплатно'}));
 await waitFor(()=>expect(screen.getByText('Исход предыдущей попытки не подтверждён. Новая генерация заблокирована до подтверждения.')).toBeInTheDocument());
 expect(screen.queryByRole('button',{name:'Сгенерировать ответ повторно'})).not.toBeInTheDocument();
 expect(retry).not.toHaveBeenCalled();
});
