import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SessionModePicker from './SessionModePicker';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';

const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('./sessionModePersistence', () => ({
  saveSessionMode: (...args) => mocks.save(...args)
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue('coach');
});
function choose(label) {
  fireEvent.click(screen.getByRole('button', { name: 'Режим AI этого сеанса' }));
  fireEvent.click(screen.getByRole('option', { name: label }));
}

test('UX R1 saved session saves IMMEDIATELY on choosing the icon; no paid call on mount', async () => {
  const onSaved = vi.fn();
  const onDirtyChange = vi.fn();
  render(<SessionModePicker userId="eric-synthetic"
    sessionId="session-1" value="account" onSaved={onSaved}
    onDirtyChange={onDirtyChange}/>);
  expect(screen.getByRole('button', { name: 'Режим AI этого сеанса' }))
    .toHaveAttribute('aria-expanded', 'false');
  expect(mocks.save).not.toHaveBeenCalled();
  choose('Коучинг');
  expect(onDirtyChange).toHaveBeenCalledWith(true);
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save).toHaveBeenCalledWith({
    userId: 'eric-synthetic', sessionId: 'session-1', mode: 'coach'
  });
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith('coach'));
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole('button', { name: 'Сохранить режим' }))
    .not.toBeInTheDocument();
  expect(screen.queryByText(/Следующий ответ использует этот выбор/))
    .not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Режим AI этого сеанса'})).toHaveTextContent('Коучинг');
});

test('UX R1 first-turn icon choice is local until first saved message, no provider call', () => {
  const onChange = vi.fn();
  render(<SessionModePicker userId="eric-synthetic" value="account"
    onNewSessionMode={onChange}/>);
  choose('Аналитика');
  expect(onChange).toHaveBeenCalledExactlyOnceWith('analytic');
  expect(mocks.save).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Режим AI этого сеанса' }))
    .toHaveAttribute('title', 'Режим AI: Аналитика');
});

test('UX R1 failed readback restores old mode and never claims saved', async () => {
  mocks.save.mockRejectedValueOnce(new Error('PRIVATE_DB_ERROR'));
  const onSaved = vi.fn(), onDirtyChange = vi.fn();
  render(<SessionModePicker userId="eric-synthetic"
    sessionId="session-1" value="account" onSaved={onSaved}
    onDirtyChange={onDirtyChange}/>);
  choose('Коучинг');
  await waitFor(() => expect(screen.getByRole('alert'))
    .toHaveTextContent('не подтверждён сервером'));
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).not.toContain('PRIVATE_DB_ERROR');
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole('button', { name: 'Режим AI этого сеанса' }))
    .toHaveAttribute('title', 'Режим AI: Как в настройках AI');
});

test('UX R1 changing owner/session discards stale server confirmation', async () => {
  let release;
  mocks.save.mockImplementationOnce(() => new Promise(resolve => {
    release = resolve;
  }));
  const onSaved = vi.fn();
  const view = render(<SessionModePicker userId="eric-synthetic"
    sessionId="session-1" value="account" onSaved={onSaved}/>);
  choose('Коучинг');
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  view.rerender(<SessionModePicker userId="jack-synthetic"
    sessionId="session-2" value="account" onSaved={onSaved}/>);
  release('coach');
  await waitFor(() => expect(screen.getByRole('button', {
    name: 'Режим AI этого сеанса'
  })).toHaveAttribute('title', 'Режим AI: Как в настройках AI'));
  expect(onSaved).not.toHaveBeenCalled();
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

test('C1 mode holds admission through save and readback settlement',async()=>{
  const tab=admitted('eric-synthetic');let release;const onSaved=vi.fn();
  mocks.save.mockImplementationOnce(args=>{expect(tab.held()).toBe(true);args.assertCurrent();return new Promise(r=>{release=r;});});
  render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <SessionModePicker userId={tab.uid} sessionId="session-1" onSaved={onSaved}/>
  </OwnerDeletionBoundary>);
  choose('Коучинг');
  await waitFor(()=>expect(mocks.save).toHaveBeenCalledOnce());
  expect(tab.held()).toBe(true);expect(onSaved).not.toHaveBeenCalled();
  await act(async()=>release('coach'));
  expect(tab.held()).toBe(false);expect(onSaved).toHaveBeenCalledExactlyOnceWith('coach');
});
test('C1 queued mode cannot write after recovery intent',async()=>{
  let release;const tab=admitted('eric-synthetic',new Promise(r=>{release=r;}));
  render(<OwnerDeletionBoundary scope={tab.admission.workspaceScope} ownerUid={tab.uid}>
    <SessionModePicker userId={tab.uid} sessionId="session-1"/>
  </OwnerDeletionBoundary>);
  choose('Коучинг');await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  tab.intent();await act(async()=>release());
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(mocks.save).not.toHaveBeenCalled();
});

test('account mode shows read-back preference without saving or pretending to be a past answer',()=>{
 const {rerender}=render(<SessionModePicker userId="synthetic" value="account" accountMode="coach"/>);
 const trigger=screen.getByRole('button',{name:'Режим AI этого сеанса'});
 expect(trigger).toHaveTextContent('Коучинг · по умолчанию');
 rerender(<SessionModePicker userId="synthetic" value="account" accountMode="reflection"/>);
 expect(trigger).toHaveTextContent('Рефлексия · по умолчанию');
 rerender(<SessionModePicker userId="synthetic" value="account"/>);
 expect(trigger).toHaveTextContent('Как в настройках AI');
 expect(mocks.save).not.toHaveBeenCalled();
});

test('A6 Auto option is explicit, persists only session mode and can return to manual',async()=>{
 const onSaved=vi.fn();
 const view=render(<SessionModePicker userId="synthetic" sessionId="session-1" value="coach" autoAvailable onSaved={onSaved}/>);
 mocks.save.mockResolvedValueOnce('auto');choose('Авто');
 await waitFor(()=>expect(onSaved).toHaveBeenCalledWith('auto'));
 expect(mocks.save).toHaveBeenCalledWith({userId:'synthetic',sessionId:'session-1',mode:'auto'});
 view.rerender(<SessionModePicker userId="synthetic" sessionId="session-1" value="auto" autoAvailable onSaved={onSaved}/>);
 mocks.save.mockResolvedValueOnce('support');choose('Поддержка');
 await waitFor(()=>expect(onSaved).toHaveBeenCalledWith('support'));
 expect(mocks.save).toHaveBeenCalledTimes(2);
});
