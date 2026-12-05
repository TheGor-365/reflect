import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SessionReadinessPanel from './SessionReadinessPanel';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';

const mocks = vi.hoisted(() => ({
  save: vi.fn(), clear: vi.fn(), readMode: vi.fn()
}));
vi.mock('./readinessPersistence', () => ({
  saveReadinessEvidence: (...args) => mocks.save(...args),
  clearReadinessEvidence: (...args) => mocks.clear(...args)
}));
vi.mock('../../api/ownerContextLevel', () => ({
  readOwnerInteractionMode: (...args) => mocks.readMode(...args)
}));
const session = {
  id: 'synthetic-eric-session', chatHistory: [{
    id: 'user-synthetic-first', role: 'user',
    content: 'Я хочу опубликовать MVP через десять дней.'
  }, {
    id: 'assistant-synthetic-first', role: 'assistant',
    content: 'Нужно уточнить ограничения'
  }]
};
const props = {
  userId: 'synthetic-eric', session, mode: 'coach',
  currentDraft: '', onFocusTurn: vi.fn()
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({
    sourceTurnId: 'user-synthetic-first',
    quote: session.chatHistory[0].content, status: 'confirmed'
  });
  mocks.clear.mockResolvedValue(true);
  mocks.readMode.mockResolvedValue('coach');
});

test('M5a owner sees zero categories, not an AI diagnosis or default percent', () => {
  render(<SessionReadinessPanel {...props}/>);
  expect(screen.getByText(/0 из 4 категорий подтверждены/)).toBeInTheDocument();
  expect(screen.getByText(/0% категорий отмечено вами/)).toBeInTheDocument();
  expect(screen.getByText(/это/i)).toBeInTheDocument();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.readMode).not.toHaveBeenCalled();
});

test('M5a exact saved quote + separate owner checkbox before atomic save', async () => {
  render(<SessionReadinessPanel {...props}/>);
  const source = screen.getByRole('combobox', {
    name: 'Моё сохранённое сообщение', hidden: true
  });
  fireEvent.change(source, { target: { value: 'user-synthetic-first' } });
  const button = screen.getByRole('button', {
    name: 'Сохранить подтверждение', hidden: true
  });
  expect(button).toBeDisabled();
  const checkbox = screen.getByRole('checkbox', { hidden: true });
  fireEvent.click(checkbox);
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
    userId: 'synthetic-eric', sessionId: 'synthetic-eric-session',
    slot: 'situation', sourceTurnId: 'user-synthetic-first',
    quote: session.chatHistory[0].content, status: 'confirmed',
    confirmed: true
  }));
  expect(screen.getByText(/Подтверждение записано в Firebase/)).toBeInTheDocument();
});

test('M5a changed quote is not source-backed: no provider or Firestore write', () => {
  render(<SessionReadinessPanel {...props}/>);
  fireEvent.change(screen.getByRole('combobox', {
    name: 'Моё сохранённое сообщение', hidden: true
  }), { target: { value: 'user-synthetic-first' } });
  fireEvent.change(screen.getByRole('textbox', {
    name: /Точная цитата из выбранного сообщения/, hidden: true
  }), { target: { value: 'В этом тексте я выдумал ограничения' } });
  fireEvent.click(screen.getByRole('checkbox', { hidden: true }));
  const button = screen.getByRole('button', {
    name: 'Сохранить подтверждение', hidden: true
  });
  expect(button).toBeDisabled();
  expect(mocks.save).not.toHaveBeenCalled();
});

test('M5a support/companion/vent never pushes readiness', async () => {
  const { rerender } = render(<SessionReadinessPanel {...props}
    mode="support"/>);
  expect(screen.queryByText(/категорий подтверждены/)).not.toBeInTheDocument();
  rerender(<SessionReadinessPanel {...props} mode="companion"/>);
  expect(screen.queryByText(/категорий подтверждены/)).not.toBeInTheDocument();
  rerender(<SessionReadinessPanel {...props} mode="coach"
    currentDraft="Просто хочу выговориться, не надо давать планов"/>);
  expect(screen.queryByText(/категорий подтверждены/)).not.toBeInTheDocument();
});

test('M5a inherited owner preference controls visibility, not grant', async () => {
  render(<SessionReadinessPanel {...props} mode="account"/>);
  await waitFor(() => expect(screen.getByText(
    /0 из 4 категорий подтверждены/
  )).toBeInTheDocument());
  expect(mocks.readMode).toHaveBeenCalledExactlyOnceWith('synthetic-eric');
  expect(mocks.save).not.toHaveBeenCalled();
});

function admitted(uid, waiting = Promise.resolve()) {
  const scope=createOwnerDeletionScope(uid), rows=new Map();
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const recovery=createAccountDeletionRecovery({storage});
  let held=false;
  const locks={request:vi.fn(async(name,{mode,signal},cb)=>{
    expect(mode).toBe('shared');await waiting;
    if(signal.aborted)throw Error('queued-aborted');
    held=true;try{return await cb({name,mode});}finally{held=false;}
  })};
  const admission=createDemoOwnerAdmission({enabled:true,origin:'http://127.0.0.1:18081',
    ownerUid:uid,auth:{currentUser:{uid}},storage,locks,scope,
    transport:{start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()},waitMs:3000});
  return {uid,admission,locks,held:()=>held,intent:()=>recovery.begin({ownerUid:uid,currentUid:uid,confirmed:true})};
}

function renderAdmitted(tab,record=session) {
  render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <SessionReadinessPanel {...props} session={record} expanded/>
  </OwnerDeletionBoundary>);
}
function confirmSource() {
  fireEvent.change(screen.getByRole('combobox',{name:'Моё сохранённое сообщение'}),{target:{value:'user-synthetic-first'}});
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button',{name:'Сохранить подтверждение'}));
}
test('C1 readiness confirmation holds admission until readback resolves',async()=>{
  const tab=admitted(props.userId);let release;
  mocks.save.mockImplementationOnce(args=>{expect(tab.held()).toBe(true);args.assertCurrent();return new Promise(r=>{release=r;});});
  renderAdmitted(tab);confirmSource();
  await waitFor(()=>expect(mocks.save).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);
  await act(async()=>release({status:'confirmed'}));
  expect(tab.held()).toBe(false);
  expect(screen.getByText(/Подтверждение записано в Firebase/)).toBeInTheDocument();
});
test('C1 queued readiness confirmation blocked after recovery intent',async()=>{
  let release;const tab=admitted(props.userId,new Promise(r=>{release=r;}));
  renderAdmitted(tab);confirmSource();
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.save).not.toHaveBeenCalled();
});
test('C1 readiness clear holds admission until confirmed removal',async()=>{
  const tab=admitted(props.userId);let release;
  mocks.clear.mockImplementationOnce(args=>{expect(tab.held()).toBe(true);args.assertCurrent();return new Promise(r=>{release=r;});});
  renderAdmitted(tab,{...session,readinessEvidence:{situation:{sourceTurnId:'user-synthetic-first',quote:session.chatHistory[0].content,status:'confirmed',confirmedByOwner:true}}});
  fireEvent.click(screen.getByRole('button',{name:'Убрать отметку категории'}));
  await waitFor(()=>expect(mocks.clear).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);await act(async()=>release(true));
  expect(tab.held()).toBe(false);
  expect(screen.getByText(/Отметка удалена из Firebase/)).toBeInTheDocument();
});
