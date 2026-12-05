import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountDeletionPanel from './AccountDeletionPanel';
import AccountDeletionRecoveryGate from './AccountDeletionRecoveryGate';
import { createDemoOwnerLifecycle } from '../../security/accountDeletionOwnerLifecycle';
import { ACCOUNT_DELETION_RECOVERY_KEY } from '../../security/accountDeletionRecovery.mjs';
import AccountAccess from './AccountAccess';
import { reauthenticateDeletionOwner } from '../../hooks/accountDeletionReauth';
import { createAccountDeletionRecovery } from '../../security/accountDeletionRecovery.mjs';
import { createDemoAccountDeletionTransport } from '../../api/accountDeletionTransport.mjs';

const sdk = vi.hoisted(() => ({ credential: vi.fn(), reauth: vi.fn() }));
vi.mock('firebase/auth', () => ({
  EmailAuthProvider: { credential: sdk.credential },
  reauthenticateWithCredential: sdk.reauth
}));
vi.mock('./OwnerDataExport', () => ({ default: () => null }));
vi.mock('../../hooks/accountAccess', () => ({
  accountErrorMessage: vi.fn(), registerCurrentAnonymous: vi.fn(),
  signInExisting: vi.fn(), signOutRegistered: vi.fn(), requestPasswordReset: vi.fn(),
  requestEmailVerification: vi.fn(), refreshVerificationStatus: vi.fn(),
  requestEmailChange: vi.fn(), reauthenticateAndRequestEmailChange: vi.fn()
}));

const startLabel = 'Отправить запрос на удаление';
const retryLabel = 'Повторить запрос на удаление';
const statusLabel = 'Проверить статус запроса';
const passwordLabel = 'Текущий пароль для удаления';
const confirmLabel = 'Подтверждаю запрос на удаление текущего аккаунта и его данных';
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const password = () => fireEvent.change(screen.getByLabelText(passwordLabel), { target: { value: 'synthetic-password' } });
const confirm = () => fireEvent.click(screen.getByLabelText(confirmLabel));
const response = (status, body) => ({ status, json: async () => body });
function fixture(guest = false) {
  const user = { uid: 'synthetic-owner', isAnonymous: guest, email: guest ? null : 'qa@example.test',
    phoneNumber: null, providerData: guest ? [] : [{ providerId: 'password' }],
    getIdToken: vi.fn(async () => 't'.repeat(32)) };
  const auth = { currentUser: user };
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const recovery = createAccountDeletionRecovery({ storage });
  const fetchImpl = vi.fn(async () => response(202, { status: 'accepted' }));
  const getLimitedUseToken = vi.fn(async () => ({ token: 'a'.repeat(32) }));
  const transport = createDemoAccountDeletionTransport({ enabled: true, origin: 'http://127.0.0.1:3456',
    auth, recovery, fetchImpl, getLimitedUseToken });
  const demo = { enabled: true, auth, recovery, transport };
  return { user, auth, demo, recovery, fetchImpl, getLimitedUseToken, map };
}
const show = f => render(<AccountDeletionPanel user={f.user} demo={f.demo}/>);
const begin = f => f.recovery.begin({ ownerUid: f.user.uid, currentUid: f.user.uid, confirmed: true });
beforeEach(() => {
  vi.resetAllMocks();
  sdk.credential.mockImplementation((email, password) => ({ email, password }));
  sdk.reauth.mockImplementation(async user => ({ user }));
});

test('AD6.4b disabled or missing demo never exposes intake', () => {
  const f = fixture();
  render(<AccountDeletionPanel user={f.user} demo={{ ...f.demo, enabled: false }}/>);
  expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.4b registered intake requires both confirmation and password, reauth before dispatch', async () => {
  const f = fixture();
  show(f);
  expect(screen.getByRole('button', { name: startLabel })).toBeDisabled();
  password();
  expect(screen.getByRole('button', { name: startLabel })).toBeDisabled();
  confirm();
  click(startLabel);
  await waitFor(() => expect(screen.getByText('Запрос принят. Завершение удаления не подтверждено.')).toBeInTheDocument());
  expect(sdk.credential).toHaveBeenCalledWith(f.user.email, 'synthetic-password');
  expect(sdk.reauth).toHaveBeenCalledWith(f.user, expect.anything());
  expect(sdk.reauth.mock.invocationCallOrder[0]).toBeLessThan(f.fetchImpl.mock.invocationCallOrder[0]);
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(f.fetchImpl.mock.calls[0][1].body).toBe('{"confirmed":true}');
  expect(f.recovery.inspect(f.user.uid).status).toBe('accepted');
  expect([...f.map.values()].join('')).not.toContain('synthetic-password');
  expect(screen.queryByLabelText(passwordLabel)).toBeNull();
});
test('AD6.4b credential failure clears password, does not send or persist intake', async () => {
  const f = fixture();
  sdk.reauth.mockRejectedValueOnce(new Error('synthetic-sensitive-error'));
  show(f); password(); confirm(); click(startLabel);
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить личность');
  expect(screen.getByLabelText(passwordLabel)).toHaveValue('');
  expect(screen.getByLabelText(confirmLabel)).not.toBeChecked();
  expect(screen.queryByText(/synthetic-sensitive-error/)).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.recovery.inspect(f.user.uid).status).toBe('idle');
});
test('AD6.4b same UID but replaced Auth object during reauth blocks dispatch', async () => {
  const f = fixture();
  let resolve;
  sdk.reauth.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  show(f); password(); confirm(); click(startLabel);
  f.auth.currentUser = { ...f.user };
  await act(async () => resolve({ user: f.user }));
  await waitFor(() => expect(screen.queryByText('Проверяем запрос…')).toBeNull());
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(f.recovery.inspect(f.user.uid).status).toBe('idle');
});
test('AD6.4b unmount during reauth never dispatches', async () => {
  const f = fixture();
  let resolve;
  sdk.reauth.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const view = show(f); password(); confirm(); click(startLabel);
  view.unmount();
  await act(async () => resolve({ user: f.user }));
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.4b duplicate clicks are blocked and credentials cleared while awaiting SDK', async () => {
  const f = fixture();
  let resolve;
  sdk.reauth.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  show(f); password(); confirm(); click(startLabel); click(startLabel);
  expect(sdk.reauth).toHaveBeenCalledOnce();
  expect(screen.getByLabelText(passwordLabel)).toHaveValue('');
  expect(screen.getByRole('button', { name: startLabel })).toBeDisabled();
  await act(async () => resolve({ user: f.user }));
  await waitFor(() => expect(f.fetchImpl).toHaveBeenCalledOnce());
});
test('AD6.4b anonymous intake preserves guest UID with no password SDK call', async () => {
  const f = fixture(true);
  show(f);
  expect(screen.queryByLabelText(passwordLabel)).toBeNull();
  confirm(); click(startLabel);
  expect(await screen.findByText('Запрос принят. Завершение удаления не подтверждено.')).toBeInTheDocument();
  expect(sdk.reauth).not.toHaveBeenCalled();
  expect(f.user.getIdToken).toHaveBeenCalledWith(true);
  expect(f.auth.currentUser).toBe(f.user);
  expect(f.recovery.inspect(f.user.uid).status).toBe('accepted');
});
test('AD6.4b lost response keeps uncertainty, no automatic retry', async () => {
  const f = fixture(true);
  f.fetchImpl.mockRejectedValueOnce(new Error('synthetic network failure'));
  show(f); confirm(); click(startLabel);
  await screen.findByText(/Результат запроса не подтверждён/);
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(f.recovery.inspect(f.user.uid).status).toBe('unconfirmed');
  expect(screen.getByRole('button', { name: retryLabel })).toBeDisabled();
  expect(screen.getByRole('button', { name: statusLabel })).toBeEnabled();
});
test('AD6.4b status requires registered reauth and cannot clear uncertainty on not-requested', async () => {
  const f = fixture();
  begin(f);
  f.fetchImpl.mockResolvedValueOnce(response(200, { status: 'not-requested' }));
  show(f);
  expect(screen.getByRole('button', { name: statusLabel })).toBeDisabled();
  password(); click(statusLabel);
  await screen.findByRole('alert');
  expect(sdk.reauth).toHaveBeenCalledOnce();
  expect(f.fetchImpl.mock.calls[0][1].body).toBe('{}');
  expect(f.recovery.inspect(f.user.uid).status).toBe('unconfirmed');
  expect(screen.getByRole('button', { name: retryLabel })).toBeDisabled();
});
test('AD6.4b explicit retry after uncertainty requires new confirmation', async () => {
  const f = fixture(true);
  begin(f); show(f);
  expect(screen.getByRole('button', { name: retryLabel })).toBeDisabled();
  confirm(); click(retryLabel);
  await screen.findByText('Запрос принят. Завершение удаления не подтверждено.');
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});
test('AD6.4b accepted status exposes neither retry nor new intake', () => {
  const f = fixture();
  begin(f);
  f.recovery.observeResponse({ ownerUid: f.user.uid, operation: 'intake', httpStatus: 202, body: { status: 'accepted' } });
  show(f);
  expect(screen.getByText(/Завершение удаления не подтверждено/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: retryLabel })).toBeNull();
  expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.4b other-owner recovery blocks actions without exposing prior UID', () => {
  const f = fixture(true);
  begin(f);
  const other = { ...f.user, uid: 'synthetic-other' };
  f.auth.currentUser = other;
  render(<AccountDeletionPanel user={other} demo={f.demo}/>);
  expect(screen.getByRole('alert')).toHaveTextContent('Операция недоступна');
  expect(screen.queryByText(f.user.uid)).toBeNull();
  expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.4b null Auth and missing capability fail closed', () => {
  render(<AccountDeletionPanel user={null}/>);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
});
test('AD6.4b owner change clears draft and cannot reuse previous confirmation', () => {
  const f = fixture();
  const view = show(f); password(); confirm();
  const other = { ...f.user, uid: 'synthetic-other' };
  f.auth.currentUser = other;
  view.rerender(<AccountDeletionPanel user={other} demo={f.demo}/>);
  expect(screen.getByLabelText(passwordLabel)).toHaveValue('');
  expect(screen.getByLabelText(confirmLabel)).not.toBeChecked();
  expect(screen.getByRole('button', { name: startLabel })).toBeDisabled();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.4b helper rejects wrong UID, missing confirmation and unsupported provider', async () => {
  const f = fixture();
  const input = { auth: f.auth, owner: f.user, ownerUid: f.user.uid, password: 'synthetic', confirmed: true };
  await expect(reauthenticateDeletionOwner({ ...input, ownerUid: 'wrong' })).rejects.toThrow('account-deletion-reauthentication-required');
  await expect(reauthenticateDeletionOwner({ ...input, confirmed: false })).rejects.toThrow();
  f.user.providerData = [{ providerId: 'google.com' }];
  await expect(reauthenticateDeletionOwner(input)).rejects.toThrow();
  expect(sdk.reauth).not.toHaveBeenCalled();
});
test('AD6.4b helper rejects mismatched reauth result UID and linked guest', async () => {
  const f = fixture();
  sdk.reauth.mockResolvedValueOnce({ user: { uid: 'wrong' } });
  await expect(reauthenticateDeletionOwner({ auth: f.auth, owner: f.user, ownerUid: f.user.uid, password: 'synthetic', confirmed: true })).rejects.toThrow();
  const g = fixture(true);
  g.user.providerData = [{ providerId: 'password' }];
  await expect(reauthenticateDeletionOwner({ auth: g.auth, owner: g.user, ownerUid: g.user.uid, password: '', confirmed: true })).rejects.toThrow();
  expect(sdk.reauth).toHaveBeenCalledOnce();
});
test('AD6.4b AccountAccess default-off, explicit settings entry only and exclusive dialog', () => {
  const f = fixture();
  const view = render(<AccountAccess user={f.user}/>);
  expect(screen.queryByRole('button', { name: 'Удаление аккаунта (демо)' })).toBeNull();
  view.rerender(<AccountAccess user={f.user} welcome deletionDemo={f.demo}/>);
  expect(screen.queryByRole('button', { name: 'Удаление аккаунта (демо)' })).toBeNull();
  view.rerender(<AccountAccess user={f.user} deletionDemo={f.demo}/>);
  click('Удаление аккаунта (демо)');
  expect(screen.getByRole('heading', { name: 'Удаление аккаунта — демо' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Выйти из аккаунта' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Изменить email' })).toBeNull();
  click('Отмена');
  expect(screen.getByRole('heading', { name: 'Ваш аккаунт' })).toBeInTheDocument();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});


function gateFixture(guest=false, pending=false, reauthenticate=reauthenticateDeletionOwner) {
  const f=fixture(guest);
  if(pending)begin(f);
  const storage={getItem:k=>f.map.get(k)??null,setItem:(k,v)=>f.map.set(k,v)};
  // Single-operation deterministic lock stub; contention covered by admission suite.
  const locks={request:async(name,{mode},callback)=>callback({name,mode})};
  const lifecycle=createDemoOwnerLifecycle({enabled:true,origin:'http://127.0.0.1:3456',
    auth:f.auth,storage,locks,transport:f.demo.transport,windowTarget:window,documentTarget:document,
    enableDeletionLane:true,reauthenticate});
  return {...f,lifecycle};
}
const gateShow=(f,props={})=>render(<AccountDeletionRecoveryGate lifecycle={f.lifecycle}
  auth={f.auth} principal={f.user} {...props}/>);
test('AD6.5c.4c recovery gate mounts outside workspace, delegates once and remains after quarantine',async()=>{
  const f=gateFixture();
  await f.lifecycle.observe(f.user);
  const back=vi.fn();
  const view=gateShow(f,{requested:true,onBack:back});
  password();confirm();click(startLabel);
  await screen.findByText('Запрос принят. Завершение удаления не подтверждено.');
  expect(f.lifecycle.getSnapshot().status).toBe('attention');
  expect(sdk.reauth).toHaveBeenCalledOnce();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button',{name:'Отмена'})).toBeNull();
  view.rerender(<AccountDeletionRecoveryGate lifecycle={f.lifecycle} auth={f.auth} principal={f.user}/>);
  expect(screen.getByText(/Завершение удаления не подтверждено/)).toBeInTheDocument();
  expect([...f.map.values()].join('')).not.toContain('synthetic-password');
  view.unmount();await f.lifecycle.dispose();
});
test('AD6.5c.4c pending reload exposes lane after actual observation without automatic dispatch',async()=>{
  const f=gateFixture(true,true),view=gateShow(f);
  expect(screen.queryByRole('button',{name:statusLabel})).toBeNull();
  await act(async()=>{await f.lifecycle.observe(f.user);});
  expect(screen.getByRole('button',{name:statusLabel})).toBeEnabled();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  f.fetchImpl.mockResolvedValueOnce(response(200,{status:'accepted'}));
  click(statusLabel);
  await screen.findByText('Запрос принят. Завершение удаления не подтверждено.');
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(sdk.reauth).not.toHaveBeenCalled();
  view.unmount();await f.lifecycle.dispose();
});
test('AD6.5c.4c storage resume reflects local acceptance without presenting correlated receipt',async()=>{
  const f=gateFixture(true,true);await f.lifecycle.observe(f.user);
  const view=gateShow(f);
  f.map.set(ACCOUNT_DELETION_RECOVERY_KEY,JSON.stringify({schemaVersion:1,uid:f.user.uid,phase:'accepted'}));
  act(()=>window.dispatchEvent(new Event('pageshow')));
  expect(screen.getByText(/Локальная запись о принятии запроса/)).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:retryLabel})).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  view.unmount();await f.lifecycle.dispose();
});
test('AD6.5c.4c principal loss removes retained actions without exposing old owner',async()=>{
  const f=gateFixture(true,true);await f.lifecycle.observe(f.user);
  const view=gateShow(f);
  f.auth.currentUser={...f.user};
  act(()=>window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('alert')).toHaveTextContent('Операция недоступна');
  expect(screen.queryByRole('button',{name:statusLabel})).toBeNull();
  expect(screen.queryByText(f.user.uid)).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
  view.unmount();await f.lifecycle.dispose();
});
test('AD6.5c.4c explicit malformed lane cannot fall back to direct transport',()=>{
  const f=fixture(true);
  render(<AccountDeletionPanel user={f.user} demo={{...f.demo,lane:null}}/>);
  expect(screen.queryByRole('button',{name:startLabel})).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
test('AD6.5c.4c local cleanup attention is independent of accepted result',async()=>{
  const f=fixture(true);
  const lane={run:vi.fn(async()=>{
    begin(f);f.recovery.observeResponse({ownerUid:f.user.uid,operation:'intake',httpStatus:202,body:{status:'accepted'}});
    return {outcome:'accepted',status:'accepted',localCleanup:'attention'};
  })};
  render(<AccountDeletionPanel user={f.user} demo={{...f.demo,lane}}/>);
  confirm();click(startLabel);
  expect(await screen.findByText(/Локальная очистка не подтверждена/)).toBeInTheDocument();
  expect(screen.getByText('Запрос принят. Завершение удаления не подтверждено.')).toBeInTheDocument();
  expect(lane.run).toHaveBeenCalledExactlyOnceWith('start',{ownerUid:f.user.uid,confirmed:true,password:''});
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(sdk.reauth).not.toHaveBeenCalled();
});


test('AD6.5c.4 composed AccountAccess delegates the demo entry outside its workspace',()=>{
  const f=fixture();
  const open=vi.fn();
  render(<AccountAccess user={f.user} deletionDemo={f.demo} onOpenDeletion={open}/>);
  click('Удаление аккаунта (демо)');
  expect(open).toHaveBeenCalledOnce();
  expect(screen.queryByRole('heading',{name:'Удаление аккаунта — демо'})).toBeNull();
  expect(f.fetchImpl).not.toHaveBeenCalled();
});
