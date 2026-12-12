import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { doc, getDoc, getDocFromServer, setDoc, serverTimestamp } from 'firebase/firestore';
import AISettings from './AISettings';
import { AI_SETTINGS_DEFAULTS } from './aiSettingsModel';

// Preferences tests cover only owner-scoped settings persistence. Consent and
// signed staging audits have separate suites; don't import their live clients.
vi.mock('./ContextConsentPanel', () => ({ default: () => null }));
vi.mock('./StagingSecurityAuditPanel', () => ({ default: () => null }));
vi.mock('./StagingConsentEndpointAuditPanel', () => ({ default: () => null }));
vi.mock('../../firebase/config', () => ({ db: {}, appId: 'reflect-8fdc8' }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db, path) => ({ path })),
  getDoc: vi.fn(),
  getDocFromServer: vi.fn(),
  setDoc: vi.fn(),
  serverTimestamp: vi.fn(() => ({ server: 'timestamp' }))
}));

async function choosePreference(label, caption) {
  fireEvent.click(await screen.findByRole('combobox', { name: new RegExp(label) }));
  fireEvent.click(screen.getByRole('option', { name: caption }));
}

beforeEach(() => {
  vi.clearAllMocks();
  getDoc.mockResolvedValue({ exists: () => false });
  setDoc.mockResolvedValue();
  getDocFromServer.mockImplementation(async () => {
    const written = setDoc.mock.lastCall?.[1];
    return written
      ? { exists: () => true, data: () => written }
      : { exists: () => false };
  });
});

test('defaults closed: never creates a doc or recommendation without an explicit save', async () => {
  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('checkbox', { name: /Предлагать рекомендации/ }))
    .not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: /Автосохранение рекомендаций/ }))
    .toBeDisabled();
  const privacy=screen.getByRole('button',{
    name:'Как работают настройки и разрешения'
  });
  expect(privacy).toHaveAttribute('aria-expanded','false');
  fireEvent.click(privacy);
  expect(screen.getByText(/Другие сеансы, дневник, профиль и цели/)).toBeInTheDocument();
  expect(screen.getByRole('checkbox',{name:/Контекст текущего сеанса/})).toBeChecked();
  expect(doc).toHaveBeenCalledWith(
    expect.anything(), 'artifacts/reflect-8fdc8/users/synthetic-owner/aiSettings/preferences'
  );
  expect(setDoc).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Сохранить настройки' })).toBeDisabled();
});

test('preferences write only to current owner, not to profile/diary or AI provider', async () => {
  render(<AISettings userId="synthetic-owner"/>);
  const recommendations = await screen.findByRole('checkbox',
    { name: /Предлагать рекомендации/ });
  fireEvent.click(recommendations);
  expect(recommendations).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox',
    { name: /Автосохранение рекомендаций/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
  expect(setDoc.mock.calls[0][0].path).toBe(
    'artifacts/reflect-8fdc8/users/synthetic-owner/aiSettings/preferences');
  expect(setDoc.mock.calls[0][1]).toEqual(expect.objectContaining({
    schemaVersion: 1, recommendationsEnabled: true,
    autoSaveRecommendations: true, updatedAt: { server: 'timestamp' }
  }));
  expect(serverTimestamp).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/Сервер Reflect применяет их к новым структурированным ответам/))
    .toBeInTheDocument();
});

test('previous saved preferences are loaded without changing Firestore', async () => {
  getDocFromServer.mockResolvedValue({ exists: () => true, data: () => ({
    schemaVersion: 1, responseDepth: 'deep', responseTone: 'supportive',
    askClarifyingQuestions: false, recommendationsEnabled: false,
    autoSaveRecommendations: false, recommendationFrequency: 'rare',
    showContextIndicator: true, updatedAt: 'server-metadata'
  }) });
  render(<AISettings userId="existing-owner"/>);
  expect(await screen.findByRole('combobox', { name: /Глубина ответа/ }))
    .toHaveTextContent('Подробно');
  expect(screen.getByRole('checkbox', { name: /Индикатор достаточности контекста/ }))
    .toBeChecked();
  expect(setDoc).not.toHaveBeenCalled();
});

test('initial load requires a server response and never silently trusts cached settings', async () => {
  // A locally cached "balanced" preference is not evidence of server state.
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({
    ...AI_SETTINGS_DEFAULTS, responseDepth: 'balanced'
  }) });
  getDocFromServer.mockRejectedValueOnce({ code: 'unavailable' });
  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Код ошибки: unavailable');
  expect(screen.queryByRole('combobox', { name: /Глубина ответа/ }))
    .not.toBeInTheDocument();
  expect(getDoc).not.toHaveBeenCalled();
  expect(setDoc).not.toHaveBeenCalled();
});

test('read denial locks form rather than overriding existing settings', async () => {
  getDocFromServer.mockRejectedValue({ code: 'permission-denied' });
  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось прочитать');
  expect(screen.queryByRole('button', { name: 'Сохранить настройки' }))
    .not.toBeInTheDocument();
  expect(setDoc).not.toHaveBeenCalled();
});

test('write failure keeps changed values visible and allows retry', async () => {
  setDoc.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined);
  render(<AISettings userId="synthetic-owner"/>);
  const toggle = await screen.findByRole('checkbox', { name: /Предлагать рекомендации/ });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Сохранение не подтверждено');
  expect(toggle).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  expect(await screen.findByText(/Сервер Reflect применяет их к новым структурированным ответам/))
    .toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledTimes(2);
});

test('invalid saved schema fails closed and is not overwritten without action', async () => {
  getDocFromServer.mockResolvedValue({ exists: () => true, data: () => ({
    schemaVersion: 10, recommendationsEnabled: true, autoSaveRecommendations: true
  }) });
  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('неизвестный формат');
  expect(screen.getByRole('checkbox', { name: /Предлагать рекомендации/ }))
    .not.toBeChecked();
  expect(setDoc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
  expect(setDoc.mock.calls[0][1].recommendationsEnabled).toBe(false);
});

test('explicit save survives remount and reloads deep preference from Firestore', async () => {
  const stored = new Map();
  const read = async reference => ({
    exists: () => stored.has(reference.path),
    data: () => stored.get(reference.path)
  });
  getDocFromServer.mockImplementation(read);
  setDoc.mockImplementation(async (reference, data) => { stored.set(reference.path, data); });

  const view = render(<AISettings userId="owner-reload"/>);
  await choosePreference('Глубина ответа', 'Подробно');
  expect(screen.getByText(/Есть несохранённые изменения/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  expect(await screen.findByText(/Настройки сохранены и подтверждены Firebase/))
    .toBeInTheDocument();
  // One authoritative read on mount, and one readback after the write.
  expect(getDocFromServer).toHaveBeenCalledTimes(2);
  view.unmount();

  render(<AISettings userId="owner-reload"/>);
  expect(await screen.findByRole('combobox', { name: /Глубина ответа/ }))
    .toHaveTextContent('Подробно');
  expect(setDoc).toHaveBeenCalledTimes(1);
});

test('switching accounts never presents another owner\'s saved depth', async () => {
  const stored = new Map();
  const read = async reference => ({
    exists: () => stored.has(reference.path),
    data: () => stored.get(reference.path)
  });
  getDocFromServer.mockImplementation(read);
  setDoc.mockImplementation(async (reference, data) => { stored.set(reference.path, data); });

  const first = render(<AISettings userId="owner-A"/>);
  await choosePreference('Глубина ответа', 'Подробно');
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  expect(await screen.findByText(/подтверждены Firebase/)).toBeInTheDocument();
  first.unmount();

  const second = render(<AISettings userId="owner-B"/>);
  expect(await screen.findByRole('combobox', { name: /Глубина ответа/ }))
    .toHaveTextContent('Сбалансированно');
  second.unmount();

  render(<AISettings userId="owner-A"/>);
  expect(await screen.findByRole('combobox', { name: /Глубина ответа/ }))
    .toHaveTextContent('Подробно');
});

test('server mismatch never shows a false positive save confirmation', async () => {
  getDocFromServer.mockResolvedValue({ exists: () => false });
  render(<AISettings userId="synthetic-owner"/>);
  await choosePreference('Глубина ответа', 'Подробно');
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('readback-mismatch');
  expect(screen.getByRole('combobox', { name: /Глубина ответа/ })).toHaveTextContent('Подробно');
  expect(screen.queryByText(/Настройки сохранены и подтверждены Firebase/))
    .not.toBeInTheDocument();
});

test('read denial shows a safe diagnostic code without exposing document paths', async () => {
  getDocFromServer.mockRejectedValueOnce({ code: 'permission-denied' });
  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Код ошибки: permission-denied');
  expect(screen.getByRole('alert')).not.toHaveTextContent('artifacts/');
  expect(setDoc).not.toHaveBeenCalled();
});

test('unsaved changes warn on reload and are not misrepresented as persisted', async () => {
  const view = render(<AISettings userId="synthetic-owner"/>);
  await choosePreference('Глубина ответа', 'Подробно');
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(setDoc).not.toHaveBeenCalled();
  view.unmount();

  render(<AISettings userId="synthetic-owner"/>);
  expect(await screen.findByRole('combobox', { name: /Глубина ответа/ }))
    .toHaveTextContent('Сбалансированно');
});


test('M4: chosen interaction mode persists after explicit save and reload', async () => {
  const stored = new Map();
  getDocFromServer.mockImplementation(async reference => ({
    exists: () => stored.has(reference.path),
    data: () => stored.get(reference.path)
  }));
  setDoc.mockImplementation(async (reference, data) => stored.set(reference.path, data));
  const page = render(<AISettings userId="m4-synthetic-owner"/>);
  const mode = await screen.findByRole('combobox', { name: /Режим Reflect AI/ });
  expect(mode).toHaveTextContent('Рефлексия');
  await choosePreference('Режим Reflect AI', 'Аналитика — факты, варианты, риски');
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
  expect(setDoc.mock.lastCall[1].interactionMode).toBe('analytic');
  expect(setDoc.mock.lastCall[1].recommendationsEnabled).toBe(false);
  page.unmount();
  render(<AISettings userId="m4-synthetic-owner"/>);
  expect(await screen.findByRole('combobox', { name: /Режим Reflect AI/ }))
    .toHaveTextContent('Аналитика');
  expect(setDoc).toHaveBeenCalledTimes(1);
});


test('C1 AI preferences hold owner fence across write and block readback after seal', async () => {
  const owner='synthetic-owner';
  const scope=createOwnerDeletionScope(owner);
  let finish,drain,drained=false;
  setDoc.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <AISettings userId={owner}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(await screen.findByRole('checkbox',{name:/Предлагать рекомендации/}));
  fireEvent.click(screen.getByRole('button',{name:'Сохранить настройки'}));
  await waitFor(()=>expect(setDoc).toHaveBeenCalledOnce());
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  await act(async()=>{finish();await drain;});
  expect(drained).toBe(true);
  expect(getDocFromServer).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Настройки сохранены и подтверждены Firebase/)).not.toBeInTheDocument();
});

test('C1 AI preference server readback remains admitted until settled; no stale confirmation', async () => {
  const owner='synthetic-owner';
  const scope=createOwnerDeletionScope(owner);
  let finish,drain,drained=false;
  getDocFromServer.mockResolvedValueOnce({exists:()=>false})
    .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <AISettings userId={owner}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(await screen.findByRole('checkbox',{name:/Предлагать рекомендации/}));
  fireEvent.click(screen.getByRole('button',{name:'Сохранить настройки'}));
  await waitFor(()=>expect(getDocFromServer).toHaveBeenCalledTimes(2));
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  await act(async()=>{finish({exists:()=>true,data:()=>setDoc.mock.lastCall[1]});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText(/Настройки сохранены и подтверждены Firebase/)).not.toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledOnce();
});

test('context application help is reversible and redundant mode description is removed',async()=>{
 render(<AISettings userId="synthetic-owner"/>);
 const mode=await screen.findByRole('combobox',{name:'Режим Reflect AI'});
 expect(mode).not.toHaveAttribute('aria-describedby');
 expect(screen.queryByText('Определяет назначение диалога, но не предоставляет доступ к личным данным.')).not.toBeInTheDocument();
 const trigger=screen.getByRole('button',{name:'Как применяются настройки контекста'});
 const panel=document.getElementById(trigger.getAttribute('aria-controls'));
 expect(panel).toHaveAttribute('aria-hidden','true');
 fireEvent.click(trigger);
 expect(panel).toHaveAttribute('aria-hidden','false');
 expect(panel).toHaveTextContent('Другие сеансы, дневник и профиль остаются закрытыми');
 fireEvent.click(trigger);
 expect(panel).toHaveAttribute('aria-hidden','true');
 expect(setDoc).not.toHaveBeenCalled();
});

test('A6 account Auto requires explicit save, readback and can be switched off',async()=>{
 const view=render(<AISettings userId="synthetic-owner" autoAvailable/>);
 await choosePreference('Режим Reflect AI','Авто — выбрать метод по намерению');
 expect(setDoc).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Сохранить настройки'}));
 await screen.findByText(/Настройки сохранены и подтверждены Firebase/);
 expect(setDoc.mock.calls[0][1].interactionMode).toBe('auto');
 view.unmount();
 render(<AISettings userId="synthetic-owner" autoAvailable/>);
 expect(await screen.findByRole('combobox',{name:/Режим Reflect AI/})).toHaveTextContent('Авто');
 await choosePreference('Режим Reflect AI','Поддержка — быть услышанным');
 fireEvent.click(screen.getByRole('button',{name:'Сохранить настройки'}));
 await waitFor(()=>expect(setDoc.mock.calls[1][1].interactionMode).toBe('support'));
});

test('A6 account Auto is not offered by an unsupported runtime; existing value is labeled unavailable',async()=>{
 const view=render(<AISettings userId="synthetic-owner"/>);
 fireEvent.click(await screen.findByRole('combobox',{name:/Режим Reflect AI/}));
 expect(screen.queryByRole('option',{name:/Авто/})).not.toBeInTheDocument();
 view.unmount();
 getDocFromServer.mockResolvedValue({exists:()=>true,data:()=>({...AI_SETTINGS_DEFAULTS,interactionMode:'auto'})});
 render(<AISettings userId="synthetic-owner"/>);
 expect(await screen.findByRole('combobox',{name:/Режим Reflect AI/})).toHaveTextContent('Авто — недоступен в этом подключении');
 expect(setDoc).not.toHaveBeenCalled();
});

for(const acknowledged of [false,true]){
 test('A6 cancel after '+(acknowledged?'ambiguous readback':'denied write')+' reloads server preferences without another write',async()=>{
  let stored={...AI_SETTINGS_DEFAULTS};
  getDocFromServer.mockImplementation(async()=>({exists:()=>true,data:()=>stored}));
  if(acknowledged){
   setDoc.mockImplementationOnce(async(_ref,value)=>{stored=value;});
   getDocFromServer.mockResolvedValueOnce({exists:()=>true,data:()=>({...AI_SETTINGS_DEFAULTS})})
     .mockRejectedValueOnce({code:'unavailable'});
  }else setDoc.mockRejectedValueOnce({code:'permission-denied'});
  render(<AISettings userId="synthetic-owner" autoAvailable/>);
  await choosePreference('Режим Reflect AI','Авто — выбрать метод по намерению');
  const save=screen.getByRole('button',{name:'Сохранить настройки'});
  fireEvent.click(save);
  await screen.findByRole('alert');
  expect(screen.getByRole('combobox',{name:/Режим Reflect AI/})).toHaveTextContent('Авто');
  fireEvent.click(screen.getByRole('button',{name:'Отменить изменения'}));
  const loaded=await screen.findByRole('combobox',{name:/Режим Reflect AI/});
  expect(loaded).toHaveTextContent(acknowledged?'Авто':'Рефлексия');
  expect(screen.getByRole('button',{name:'Сохранить настройки'})).toBeDisabled();
  expect(setDoc).toHaveBeenCalledOnce();
  expect(getDocFromServer).toHaveBeenCalledTimes(acknowledged?3:2);
 });
}
