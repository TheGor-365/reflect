import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import Sessions from './Sessions';

const mocks = vi.hoisted(() => ({
  ai: vi.fn(), create: vi.fn(), append: vi.fn(),
  clearFeedback: vi.fn(), save: vi.fn(), clear: vi.fn()
}));
// This suite verifies local session persistence/reply behavior, not signed
// Railway recovery. Transport authorization is exercised in dedicated tests.
vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiRecoveryEnabled: false,
  readRailwayTurnStatus: vi.fn()
}));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('../../api/reflectAssistantService', () => ({
  AI_SESSION_ENABLED: true, getAnalysisFromAI: mocks.ai
}));
vi.mock('./sessionPersistence', () => ({
  createDurableSession: mocks.create,
  appendDurableTurn: mocks.append
}));
vi.mock('../../hooks/useEntrySave', () => ({
  useEntrySave: () => ({
    status: 'idle', save: mocks.save, clearFeedback: mocks.clearFeedback
  })
}));
vi.mock('../../components/common/ProtectedDraftControls', async () => {
  const ReactModule = await import('react');
  const R = ReactModule.default;
  return {
    default: R.forwardRef(function StubDraft(_props, ref) {
      R.useImperativeHandle(ref, () => ({ clearAfterCommit: mocks.clear }));
      return R.createElement('span', null, 'Protected draft retained');
    })
  };
});
const defaultProps = {
  sessions: [], profile: { privateMemo: 'NO_PROFILE_FOR_AI' },
  userId: 'demo-owner', currentSessionId: 'new',
  setCurrentSessionId: vi.fn(), onStartNewSession: vi.fn()
};
function Harness() {
  const [selectedId, setSelectedId] = useState('new');
  return <Sessions {...defaultProps}
    currentSessionId={selectedId} setCurrentSessionId={setSelectedId}/>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ai.mockResolvedValue({ response: 'Начните с одного шага.', actualUsdTicks: 190000 });
  mocks.create.mockResolvedValue({ id: 'new-synthetic-session-id', title: 'Сеанс' });
  mocks.append.mockResolvedValue('new-synthetic-session-id');
  mocks.clear.mockResolvedValue(undefined);
});

test('explicit send persists owner message before Grok and automatically saves the answer', async () => {
  const order = [];
  mocks.create.mockImplementation(async (_owner, turn) => {
    order.push('user-saved');
    expect(turn.content).toBe('Только этот текст');
    return { id: 'new-synthetic-session-id', title: 'Сеанс' };
  });
  mocks.ai.mockImplementation(async () => {
    order.push('provider');
    return { response: 'Начните с одного шага.', actualUsdTicks: 190000 };
  });
  mocks.append.mockImplementation(async () => { order.push('assistant-saved'); });
  render(<Harness />);
  const textbox = screen.getByRole('textbox', { name: 'Сообщение для сеанса' });
  fireEvent.change(textbox, { target: { value: 'Только этот текст' } });
  const privacy = screen.getByRole('button',{name:'Приватность и сохранение'});
  expect(privacy).toHaveAttribute('aria-expanded','false');
  expect(privacy).toHaveAttribute('id','reflect-session-send-privacy');
  expect(textbox.getAttribute('aria-describedby')).toContain(privacy.id);
  fireEvent.click(privacy);
  expect(privacy).toHaveAttribute('aria-expanded','true');
  expect(screen.getByText(/xAI может хранить API-запрос/)).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
  await waitFor(() => expect(mocks.append).toHaveBeenCalledOnce());
  expect(order).toEqual(['user-saved', 'provider', 'assistant-saved']);
  expect(mocks.ai.mock.calls[0]).toHaveLength(4);
  expect(mocks.ai.mock.calls[0][2]).toBeNull();
  expect(mocks.ai.mock.calls[0][3]).toEqual({expectedOwner:defaultProps.userId,assertCurrent:expect.any(Function)});
  expect(mocks.ai.mock.calls[0][0]).toBe('Только этот текст');
  expect(JSON.stringify(mocks.append.mock.calls)).not.toContain('NO_PROFILE_FOR_AI');
  expect(screen.getByText('Начните с одного шага.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Сохранить сеанс' })).toBeNull();
});

test('failed provider call leaves a durable user turn; never silently retries or leaks provider errors', async () => {
  mocks.ai.mockRejectedValueOnce(new Error('SENSITIVE_PROVIDER_BODY'));
  render(<Harness />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение для сеанса' }), {
    target: { value: 'Исходный пользовательский текст' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
  await waitFor(() => expect(mocks.ai).toHaveBeenCalledOnce());
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create.mock.calls[0][1].content).toBe('Исходный пользовательский текст');
  expect(mocks.append).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  expect(screen.getByRole('alert').textContent).not.toContain('SENSITIVE_PROVIDER_BODY');
  expect(mocks.ai).toHaveBeenCalledOnce();
});


test('M4.2 new session stores selected AI mode before first paid provider call', async () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', {
    name: 'Режим AI этого сеанса'
  }));
  fireEvent.click(screen.getByRole('option', { name: 'Коучинг' }));
  expect(screen.getByRole('button', {
    name: 'Режим AI этого сеанса'
  })).toHaveAttribute('title', 'Режим AI: Коучинг');
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.ai).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox', {
    name: 'Сообщение для сеанса'
  }), { target: { value: 'Помоги оценить следующие шаги' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }));
  await waitFor(() => expect(mocks.ai).toHaveBeenCalledOnce());
  expect(mocks.create.mock.calls[0][1]).toMatchObject({
    role: 'user', content: 'Помоги оценить следующие шаги',
    interactionMode: 'coach'
  });
  expect(mocks.create).toHaveBeenCalledOnce();
});


test('C1 paid send guard reaches transport and owner fence drains before stale completion',async()=>{
  const owner=defaultProps.userId,scope=createOwnerDeletionScope(owner);
  let finish,check,drain,drained=false;
  mocks.ai.mockImplementationOnce((_message,_request,_recovery,options)=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}><Harness/></OwnerDeletionBoundary>);
  fireEvent.change(screen.getByRole('textbox',{name:'Сообщение для сеанса'}),{target:{value:'Синтетический вопрос'}});
  fireEvent.click(screen.getByRole('button',{name:'Отправить сообщение'}));
  await waitFor(()=>expect(mocks.ai).toHaveBeenCalledOnce());
  expect(mocks.ai.mock.lastCall[3]).toEqual({expectedOwner:owner,assertCurrent:expect.any(Function)});
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({response:'Синтетический ответ'});await drain;});
  expect(drained).toBe(true);
  expect(mocks.append).not.toHaveBeenCalled();
  expect(screen.queryByText('Синтетический ответ')).not.toBeInTheDocument();
});