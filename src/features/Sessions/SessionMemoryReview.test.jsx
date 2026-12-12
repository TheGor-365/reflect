import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import SessionMemoryReview from './SessionMemoryReview';

const mocks = vi.hoisted(() => ({
  list: vi.fn(), preview: vi.fn()
}));
vi.mock('../../api/contextConsentService', () => ({
  CONTEXT_SCOPE: 'session-turns',
  requestContextConsent: mocks.list
}));
vi.mock('../../api/sessionMemoryPreviewService', () => ({
  sessionMemoryPreviewUiEnabled: true,
  requestSessionMemoryPreview: mocks.preview
}));
vi.mock('../../api/sessionMemoryReplyService', () => ({
  sessionMemoryReplyUiEnabled: true
}));

const sessionId = 'session-123';
const one = {
  sourceId: sessionId, requestId: 'request-fixture-123456789',
  approvalDigest: 'a'.repeat(64),
  turns: [{ sourceTurnId: 'user-prior', role: 'user',
    content: 'Ранее я уже объяснил ограничение.', truncated: false }],
  totalBytes: 80, truncated: false
};
const props = { sessionId, userId: 'eric-synthetic',
  draftMessage: 'Это новый вопрос', disabled: false };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', { randomUUID: () => 'request-fixture-123456789' });
  mocks.list.mockResolvedValue({ grants: [{
    grantId: 'grant-fixture-1234567890', sourceId: sessionId,
    scope: 'session-turns', expiresAtMs: Date.now() + 600000
  }] });
  mocks.preview.mockResolvedValue(one);
});
afterEach(() => vi.unstubAllGlobals());

test('no automatic grant lookup, preview, consent or provider send on mount', () => {
  render(<SessionMemoryReview {...props}/>);
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.preview).not.toHaveBeenCalled();
  expect(screen.getByText(/не разрешение передать историю в xAI/))
    .toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Посмотреть до четырёх реплик',
    hidden: true })).toBeDisabled();
});

test('requires verified existing grant and explicit user click for preview', async () => {
  render(<SessionMemoryReview {...props}/>);
  fireEvent.click(screen.getByRole('button', {name:'Проверить разрешение', hidden:true}));
  await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ action:'list' },expect.objectContaining({expectedOwner:props.userId,assertCurrent:expect.any(Function)})));
  await waitFor(() => expect(screen.getByRole('button',{
    name:'Посмотреть до четырёх реплик',hidden:true
  })).toBeEnabled());
  expect(mocks.preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(1));
  expect(mocks.preview.mock.calls[0][0]).toMatchObject({
    sourceId:sessionId, message:'Это новый вопрос',
    requestId:'request-fixture-123456789'
  });
  expect(await screen.findByText('Ранее я уже объяснил ограничение.'))
    .toBeInTheDocument();
  expect(screen.getByText(/не отправлялись/)).toBeInTheDocument();
  const checkbox = screen.getByRole('checkbox', { hidden:true });
  fireEvent.click(checkbox);
  expect(screen.getByText(/Просмотр отмечен только на этом экране/))
    .toBeInTheDocument();
});

test('changing draft invalidates the inspected preview and cached grant', async () => {
  const { rerender } = render(<SessionMemoryReview {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить разрешение',hidden:true}));
  await waitFor(() => expect(screen.getByRole('button',{
    name:'Посмотреть до четырёх реплик',hidden:true
  })).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  rerender(<SessionMemoryReview {...props} draftMessage="Другое сообщение"/>);
  await waitFor(() => expect(screen.queryByText('Ранее я уже объяснил ограничение.'))
    .not.toBeInTheDocument());
  expect(screen.getByRole('button',{name:'Посмотреть до четырёх реплик',
    hidden:true})).toBeDisabled();
});

test('revoked or expired grant cannot trigger a preview', async () => {
  mocks.list.mockResolvedValue({ grants: [] });
  render(<SessionMemoryReview {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить разрешение',hidden:true}));
  await waitFor(() => expect(screen.getByText(/Действующего разрешения/))
    .toBeInTheDocument());
  fireEvent.click(screen.getByRole('button',{
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  expect(mocks.preview).not.toHaveBeenCalled();
});

test('owner must approve both viewed excerpts and ONE external paid send', async () => {
  const onConfirmHistory = vi.fn().mockResolvedValue(true);
  render(<SessionMemoryReview {...props} onConfirmHistory={onConfirmHistory}/>);
  expect(onConfirmHistory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name:'Проверить разрешение',hidden:true}));
  await waitFor(() => expect(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  expect(screen.queryByRole('button', {
    name:/Отправить в Grok с историей/,hidden:true
  })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', {hidden:true}));
  const paid = screen.getByRole('button', {
    name:/Отправить в Grok с историей/,hidden:true
  });
  expect(paid).toBeDisabled();
  expect(onConfirmHistory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', {
    name:/Я отдельно разрешаю передать/,hidden:true
  }));
  expect(paid).toBeEnabled();
  fireEvent.click(paid);
  await waitFor(() => expect(onConfirmHistory).toHaveBeenCalledTimes(1));
  expect(onConfirmHistory.mock.calls[0][0]).toEqual({
    sourceId: sessionId, message: props.draftMessage,
    requestId: 'request-fixture-123456789',
    approvedDigest: 'a'.repeat(64),
    grantId: 'grant-fixture-1234567890', confirmed: true
  });
  expect(screen.queryByText('Ранее я уже объяснил ограничение.'))
    .not.toBeInTheDocument();
  expect(screen.getByRole('button', {
    name:'Проверить разрешение',hidden:true
  })).toBeDisabled();
  fireEvent.click(paid);
  expect(onConfirmHistory).toHaveBeenCalledTimes(1);
});

test('cancelling the reviewed preview never sends history', async () => {
  const onConfirmHistory = vi.fn();
  render(<SessionMemoryReview {...props} onConfirmHistory={onConfirmHistory}/>);
  fireEvent.click(screen.getByRole('button', {name:'Проверить разрешение',hidden:true}));
  await waitFor(() => expect(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  fireEvent.click(screen.getByRole('checkbox', {hidden:true}));
  fireEvent.click(screen.getByRole('checkbox', {
    name:/Я отдельно разрешаю передать/,hidden:true
  }));
  fireEvent.click(screen.getByRole('button', {name:'Скрыть просмотр',hidden:true}));
  expect(screen.queryByRole('button', {
    name:/Отправить в Grok с историей/,hidden:true
  })).not.toBeInTheDocument();
  expect(onConfirmHistory).not.toHaveBeenCalled();
});

test('changing question or session invalidates paid confirmation without a call', async () => {
  const onConfirmHistory = vi.fn();
  const {rerender} = render(
    <SessionMemoryReview {...props} onConfirmHistory={onConfirmHistory}/>
  );
  fireEvent.click(screen.getByRole('button', {name:'Проверить разрешение',hidden:true}));
  await waitFor(() => expect(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', {
    name:'Посмотреть до четырёх реплик',hidden:true
  }));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  fireEvent.click(screen.getByRole('checkbox', {hidden:true}));
  rerender(<SessionMemoryReview {...props} draftMessage="Новый вопрос"
    onConfirmHistory={onConfirmHistory}/>);
  await waitFor(() => expect(screen.queryByText('Ранее я уже объяснил ограничение.'))
    .not.toBeInTheDocument());
  expect(onConfirmHistory).not.toHaveBeenCalled();
});

test('M3 tier change invalidates inspected deep excerpts and blocks stale send', async () => {
  const onConfirmHistory = vi.fn();
  const deepPreview = { ...one, contextLevel: 'deep' };
  mocks.preview.mockResolvedValueOnce(deepPreview);
  const { rerender } = render(<SessionMemoryReview {...props}
    contextLevel="deep" onConfirmHistory={onConfirmHistory}/>);
  fireEvent.click(screen.getByRole('button', {
    name:'Проверить разрешение',hidden:true
  }));
  await waitFor(() => expect(screen.getByRole('button', {
    name:'Посмотреть до 6 реплик',hidden:true
  })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', {
    name:'Посмотреть до 6 реплик',hidden:true
  }));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  expect(mocks.preview.mock.calls[0][0].contextLevel).toBe('deep');
  rerender(<SessionMemoryReview {...props}
    contextLevel="optimal" onConfirmHistory={onConfirmHistory}/>);
  await waitFor(() => expect(screen.queryByText(
    'Ранее я уже объяснил ограничение.'
  )).not.toBeInTheDocument());
  expect(screen.getByRole('button', {
    name:'Посмотреть до 2 реплик',hidden:true
  })).toBeDisabled();
  expect(onConfirmHistory).not.toHaveBeenCalled();
});


test('C1 session grant lookup drains and cannot enable preview after seal', async () => {
  const scope=createOwnerDeletionScope(props.userId);
  let finish,check,drain,drained=false;
  mocks.list.mockImplementationOnce((_cmd,options)=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={props.userId}>
    <SessionMemoryReview {...props}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить разрешение',hidden:true}));
  await waitFor(()=>expect(mocks.list).toHaveBeenCalledOnce());
  expect(mocks.list).toHaveBeenCalledWith({action:'list'},expect.objectContaining({expectedOwner:props.userId}));
  await act(async()=>{drain=scope.sealAndDrain(props.userId).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({grants:[{grantId:'g1',sourceId:sessionId,scope:'session-turns',expiresAtMs:Date.now()+600000}]});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText(/Разрешение найдено/)).not.toBeInTheDocument();
  expect(mocks.preview).not.toHaveBeenCalled();
});


test('C1 session memory preview holds owner admission and cannot authorize stale history after seal', async () => {
  const scope=createOwnerDeletionScope(props.userId);
  const onConfirmHistory=vi.fn();
  let finish,check,drain,drained=false;
  mocks.preview.mockImplementationOnce((_payload,options)=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={props.userId}>
    <SessionMemoryReview {...props} onConfirmHistory={onConfirmHistory}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить разрешение',hidden:true}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Посмотреть до четырёх реплик',hidden:true})).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'Посмотреть до четырёх реплик',hidden:true}));
  await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());
  expect(mocks.preview.mock.lastCall[1]).toEqual(expect.objectContaining({expectedOwner:props.userId,assertCurrent:expect.any(Function)}));
  await act(async()=>{drain=scope.sealAndDrain(props.userId).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish(one);await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText('Ранее я уже объяснил ограничение.')).not.toBeInTheDocument();
  expect(onConfirmHistory).not.toHaveBeenCalled();
});


test.each([true,false])('A6 history advisory retains exact consent and submits one deliberate choice (switch=%s)',async change=>{
  const onConfirmHistory=vi.fn().mockResolvedValue(true);
  render(<SessionMemoryReview {...props} onConfirmHistory={onConfirmHistory}
    modeSuggestion={{method:'support',configuredMode:'coach',reason:'Вы просите выслушать или поддержать.'}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить разрешение',hidden:true}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Посмотреть до четырёх реплик',hidden:true})).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'Посмотреть до четырёх реплик',hidden:true}));
  await screen.findByText('Ранее я уже объяснил ограничение.');
  fireEvent.click(screen.getByRole('checkbox',{hidden:true}));
  const alternative=screen.getByRole('button',{name:'Сменить для ответа и отправить с историей',hidden:true});
  const keep=screen.getByRole('button',{name:'Оставить режим и отправить с историей',hidden:true});
  expect(alternative).toBeDisabled();expect(keep).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox',{name:/Я отдельно разрешаю передать/,hidden:true}));
  fireEvent.click(change?alternative:keep);
  await waitFor(()=>expect(onConfirmHistory).toHaveBeenCalledOnce());
  expect(onConfirmHistory.mock.calls[0][0]).toEqual({sourceId:sessionId,message:props.draftMessage,
    requestId:one.requestId,approvedDigest:one.approvalDigest,grantId:'grant-fixture-1234567890',confirmed:true,
    ...(change?{suggestedMode:'support'}:{})});
  fireEvent.click(change?keep:alternative);
  expect(onConfirmHistory).toHaveBeenCalledOnce();expect(mocks.preview).toHaveBeenCalledOnce();
});
