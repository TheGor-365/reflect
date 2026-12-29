import React, { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProtectedDraftControls from './ProtectedDraftControls';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { ACCOUNT_ADMISSION_LOCK, createDemoOwnerAdmission } from '../../security/accountDeletionAdmission';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';
import {
  discardProtectedDraft, openProtectedDraft, protectedDraftExists
} from '../../security/protectedDraft';

vi.mock('../../security/protectedDraft', () => ({
  discardProtectedDraft: vi.fn(),
  openProtectedDraft: vi.fn(),
  protectedDraftExists: vi.fn()
}));

const phrase = 'some-long-independent-phrase';
const defaultValue = { title: 'Note', text: 'Synthetic multiline\ntext' };
const props = {
  userId: 'synthetic-uid', surface: 'diary-new',
  value: defaultValue, onRestore: vi.fn()
};
let handle;
beforeEach(() => {
  vi.clearAllMocks();
  handle = { recovered: null, write: vi.fn().mockResolvedValue(undefined),
    discard: vi.fn() };
  openProtectedDraft.mockResolvedValue(handle);
  protectedDraftExists.mockReturnValue(false);
});

async function enableDraft(properties = props) {
  render(<ProtectedDraftControls {...properties} />);
  fireEvent.click(screen.getByRole('button', { name: 'Включить шифрование черновика' }));
  fireEvent.change(screen.getByPlaceholderText('Минимум 12 символов'), {
    target: { value: phrase }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Включить' }));
  await waitFor(() => expect(openProtectedDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      uid: properties.userId, surface: properties.surface, passphrase: phrase
    })
  ));
}

test('drafts are opt-in and not written during default journal editing', () => {
  render(<ProtectedDraftControls {...props}/>);
  expect(openProtectedDraft).not.toHaveBeenCalled();
  expect(screen.getByText(/По желанию: шифрование/)).toBeInTheDocument();
});

test('after opt-in shows confirmed encryption status only after local write', async () => {
  await enableDraft();
  await waitFor(() => expect(handle.write).toHaveBeenCalledWith(defaultValue));
  expect(await screen.findByText('Черновик зашифрован и сохранён на устройстве.'))
    .toBeInTheDocument();
});

test('unlock restores existing encrypted text instead of silently replacing it', async () => {
  protectedDraftExists.mockReturnValue(true);
  handle.recovered = { title: 'Recovered title', text: 'Recovered private text' };
  const onRestore = vi.fn();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ProtectedDraftControls {...props} onRestore={onRestore}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Восстановить локальный черновик' }));
  fireEvent.change(screen.getByPlaceholderText('Минимум 12 символов'), {
    target: { value: phrase }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Расшифровать' }));
  await waitFor(() => expect(onRestore).toHaveBeenCalledWith(handle.recovered));
  expect(confirm).toHaveBeenCalledOnce();
  confirm.mockRestore();
});

test('failed encrypted write is shown as error, never success', async () => {
  handle.write.mockRejectedValue(new Error('Зашифрованный черновик изменился в другой вкладке.'));
  await enableDraft();
  expect(await screen.findByRole('alert')).toHaveTextContent('другой вкладке');
  expect(screen.queryByText('Черновик зашифрован и сохранён на устройстве.'))
    .not.toBeInTheDocument();
});

test('server-confirmed write removes only the currently unlocked encrypted draft', async () => {
  const ref = createRef();
  render(<ProtectedDraftControls {...props} ref={ref}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Включить шифрование черновика' }));
  fireEvent.change(screen.getByPlaceholderText('Минимум 12 символов'), {
    target: { value: phrase }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Включить' }));
  await waitFor(() => expect(handle.write).toHaveBeenCalled());
  await ref.current.clearAfterCommit();
  expect(handle.discard).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Включить шифрование черновика' }))
    .toBeInTheDocument();
  expect(discardProtectedDraft).not.toHaveBeenCalled();
});

test('compact session draft starts unobtrusively and still requires explicit protection', () => {
  render(<ProtectedDraftControls {...props} surface="session-new" compact />);
  expect(screen.getByText('Локальный черновик')).toBeInTheDocument();
  expect(screen.getByText(/Зашифрованная копия останется в этом браузере/)).toBeInTheDocument();
  expect(screen.queryByText(/AES-GCM/)).not.toBeInTheDocument();
  expect(openProtectedDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Защитить текст на устройстве' }));
  expect(screen.getByText('Придумайте отдельную фразу')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Минимум 12 символов')).toBeInTheDocument();
  expect(openProtectedDraft).not.toHaveBeenCalled();
});

function scopedDraft(scope, properties = props, ref) {
  return render(<OwnerDeletionBoundary scope={scope} ownerUid={properties.userId}>
    <ProtectedDraftControls {...properties} ref={ref}/>
  </OwnerDeletionBoundary>);
}
function unlockScoped() {
  fireEvent.click(screen.getByRole('button', { name: 'Включить шифрование черновика' }));
  fireEvent.change(screen.getByPlaceholderText('Минимум 12 символов'), { target: { value: phrase } });
  fireEvent.click(screen.getByRole('button', { name: 'Включить' }));
}
test('AD6.5b.2 injects same scope fence and cancels scheduled draft write on quarantine', async () => {
  const scope = createOwnerDeletionScope(props.userId);
  scopedDraft(scope);
  unlockScoped();
  await screen.findByText('Шифруем изменения… Не закрывайте вкладку до подтверждения.');
  expect(openProtectedDraft).toHaveBeenCalledWith(expect.objectContaining({ draftFence: scope.draftFence }));
  await act(async () => { await scope.sealAndDrain(props.userId); });
  expect(screen.queryByLabelText('Защищённый локальный черновик')).toBeNull();
  await act(async () => { await new Promise(r => setTimeout(r, 400)); });
  expect(handle.write).not.toHaveBeenCalled();
});
test('AD6.5b.2 late unlock cannot restore private payload after scope is sealed', async () => {
  const scope = createOwnerDeletionScope(props.userId);
  const onRestore = vi.fn();
  let resolve;
  openProtectedDraft.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  scopedDraft(scope, { ...props, onRestore });
  unlockScoped();
  await waitFor(() => expect(openProtectedDraft).toHaveBeenCalledOnce());
  await act(async () => { await scope.sealAndDrain(props.userId); });
  await act(async () => resolve({ ...handle, recovered: { title: 'Synthetic', text: 'Private' } }));
  expect(onRestore).not.toHaveBeenCalled();
  expect(handle.write).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
});
test('AD6.5b.2 stale clearAfterCommit cannot discard after owner quarantine', async () => {
  const scope = createOwnerDeletionScope(props.userId);
  const ref = createRef();
  let resolve;
  handle.write.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  scopedDraft(scope, props, ref);
  unlockScoped();
  await waitFor(() => expect(handle.write).toHaveBeenCalledOnce());
  let pending;
  act(() => { pending = ref.current.clearAfterCommit(); });
  await act(async () => { await scope.sealAndDrain(props.userId); });
  await act(async () => { resolve(); await pending; });
  expect(handle.discard).not.toHaveBeenCalled();
  expect(discardProtectedDraft).not.toHaveBeenCalled();
});

function admittedDraft({ waitForLock } = {}) {
  const uid = props.userId;
  const scope = createOwnerDeletionScope(uid);
  const rows = new Map();
  const storage = {getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
  const recovery = createAccountDeletionRecovery({storage});
  let active = false;
  const locks = {request:vi.fn(async (name,{mode,signal},callback)=>{
    expect(name).toBe(ACCOUNT_ADMISSION_LOCK);
    expect(mode).toBe('shared');
    if (waitForLock) await waitForLock(locks.request.mock.calls.length);
    if (signal.aborted) throw Error('queued-aborted');
    active = true;
    try { return await callback({name,mode}); }
    finally { active = false; }
  })};
  const auth = {currentUser:{uid}};
  const transport = {start:vi.fn(),retry:vi.fn(),checkStatus:vi.fn()};
  const admission = createDemoOwnerAdmission({enabled:true,origin:'http://127.0.0.1:18081',
    ownerUid:uid,auth,storage,locks,scope,transport,waitMs:3000});
  return {scope,admission,recovery,locks,active:()=>active};
}

test('AD6.5c.3a unlock, autosave and confirmed clear execute within shared admission', async () => {
  const tab = admittedDraft();
  const ref = createRef();
  openProtectedDraft.mockImplementationOnce(async () => {
    expect(tab.active()).toBe(true); return handle;
  });
  handle.write.mockImplementation(async () => { expect(tab.active()).toBe(true); });
  handle.discard.mockImplementation(() => { expect(tab.active()).toBe(true); });
  scopedDraft(tab.admission.workspaceScope, props, ref);
  unlockScoped();
  expect(await screen.findByText('Черновик зашифрован и сохранён на устройстве.')).toBeInTheDocument();
  expect(openProtectedDraft).toHaveBeenCalledWith(expect.objectContaining({draftFence:tab.scope.draftFence}));
  await act(async () => { await ref.current.clearAfterCommit(); });
  expect(handle.discard).toHaveBeenCalledOnce();
  expect(tab.locks.request).toHaveBeenCalledTimes(3);
  expect(tab.active()).toBe(false);
});
test('AD6.5c.3a explicit locked-copy discard is also admitted', async () => {
  const tab = admittedDraft();
  protectedDraftExists.mockReturnValue(true);
  discardProtectedDraft.mockImplementationOnce(() => { expect(tab.active()).toBe(true); });
  const confirm = vi.spyOn(window,'confirm').mockReturnValue(true);
  try {
    scopedDraft(tab.admission.workspaceScope);
    fireEvent.click(screen.getByRole('button',{name:'Удалить локальную зашифрованную копию'}));
    await waitFor(()=>expect(discardProtectedDraft).toHaveBeenCalledWith(props.userId,props.surface,undefined,tab.scope.draftFence));
    expect(tab.locks.request).toHaveBeenCalledOnce();
  } finally { confirm.mockRestore(); }
});
test('AD6.5c.3a queued unlock cannot decrypt or restore after recovery intent', async () => {
  let release;
  const waiting = new Promise(r=>{release=r;});
  const tab = admittedDraft({waitForLock:()=>waiting});
  const restore = vi.fn();
  scopedDraft(tab.admission.workspaceScope,{...props,onRestore:restore});
  unlockScoped();
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledOnce());
  expect(openProtectedDraft).not.toHaveBeenCalled();
  tab.recovery.begin({ownerUid:props.userId,currentUid:props.userId,confirmed:true});
  await act(async()=>{release();});
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(openProtectedDraft).not.toHaveBeenCalled();
  expect(restore).not.toHaveBeenCalled();
});
test('AD6.5c.3a queued autosave cannot write after recovery intent', async () => {
  let release;
  const waiting = new Promise(r=>{release=r;});
  const tab = admittedDraft({waitForLock:n=>n===2?waiting:undefined});
  scopedDraft(tab.admission.workspaceScope);
  unlockScoped();
  await waitFor(()=>expect(tab.locks.request).toHaveBeenCalledTimes(2));
  expect(handle.write).not.toHaveBeenCalled();
  tab.recovery.begin({ownerUid:props.userId,currentUid:props.userId,confirmed:true});
  await act(async()=>{release();});
  expect(await screen.findByRole('status')).toHaveTextContent('Завершение удаления не подтверждено');
  expect(handle.write).not.toHaveBeenCalled();
});

test('directory suspension removes draft controls but retains acknowledged-write cleanup', async () => {
  const ref=createRef();
  const view=render(<ProtectedDraftControls {...props} ref={ref}/>);
  unlockScoped();
  await waitFor(()=>expect(handle.write).toHaveBeenCalledOnce());
  view.rerender(<ProtectedDraftControls {...props} ref={ref} suspended/>);
  expect(screen.queryByLabelText('Защищённый локальный черновик')).toBeNull();
  expect(screen.queryByPlaceholderText('Минимум 12 символов')).toBeNull();
  await act(async()=>{await ref.current.clearAfterCommit();});
  expect(handle.discard).toHaveBeenCalledOnce();
  view.rerender(<ProtectedDraftControls {...props} ref={ref}/>);
  expect(screen.getByRole('button',{name:'Включить шифрование черновика'})).toBeInTheDocument();
  expect(discardProtectedDraft).not.toHaveBeenCalled();
});
