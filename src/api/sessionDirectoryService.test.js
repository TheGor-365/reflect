import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  user: { uid: 'alice', getIdToken: vi.fn() },
  auth: { app: { options: { projectId: 'reflect-ai-staging',
    appId: '1:599679789981:web:d4d8743dbff0fe40af1d74' } }, currentUser: null },
  token: vi.fn()
}));
vi.mock('firebase/app-check', () => ({ getLimitedUseToken: state.token }));
vi.mock('../firebase/config', () => ({
  auth: state.auth, appCheckClient: {}, stagingAppCheckEnabled: true,
  hostedAiEnabled: false, appId: 'reflect-8fdc8'
}));
import { readSessionDirectory, SESSION_DIRECTORY_MAX_PAGES, SESSION_DIRECTORY_PAGE_SIZE } from './sessionDirectoryService';
const fetchMock = vi.fn();
const page = (ids, nextAfter = null) => ({ status: 200, json: async () => ({ ids, nextAfter }) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_DIRECTORY', 'true');
  vi.stubEnv('VITE_REFLECT_RAILWAY_AI_ORIGIN', 'https://reflect-ai-api-staging.up.railway.app');
  vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false');
  state.auth.currentUser = state.user;
  state.user.getIdToken.mockResolvedValue('synthetic-id');
  state.token.mockResolvedValue({token:'synthetic-attestation'});
  fetchMock.mockResolvedValue(page([]));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('guarded session directory transport', () => {
  it('reads two pages using fresh limited-use token for each and never sends UID', async () => {
    state.token.mockResolvedValueOnce({token:'first'}).mockResolvedValueOnce({token:'second'});
    fetchMock.mockResolvedValueOnce(page(['a','b'],'b')).mockResolvedValueOnce(page(['c']));
    await expect(readSessionDirectory('alice')).resolves.toEqual(['a','b','c']);
    expect(state.token).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url, opts]) => [url, JSON.parse(opts.body), opts.headers['X-Firebase-AppCheck']]))
      .toEqual([
        ['https://reflect-ai-api-staging.up.railway.app/v1/privacy/session-directory',{after:null},'first'],
        ['https://reflect-ai-api-staging.up.railway.app/v1/privacy/session-directory',{after:'b'},'second']
      ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({redirect:'error',credentials:'omit',cache:'no-store'});
  });
  it.each([['VITE_ENABLE_REFLECT_SESSION_DIRECTORY','false'],
    ['VITE_REFLECT_RAILWAY_AI_ORIGIN','https://foreign.invalid'],
    ['VITE_USE_FIREBASE_EMULATORS','true']])('rejects unapproved configuration %s', async (key,value) => {
    vi.stubEnv(key,value);
    await expect(readSessionDirectory('alice')).rejects.toThrow('session-directory-unavailable');
    expect(state.token).not.toHaveBeenCalled();expect(fetchMock).not.toHaveBeenCalled();
  });
  it('rejects a foreign owner or closed admission before token acquisition', async () => {
    await expect(readSessionDirectory('bob')).rejects.toThrow();
    await expect(readSessionDirectory('alice',{assertCurrent:()=>{throw Error('closed');}})).rejects.toThrow();
    expect(state.token).not.toHaveBeenCalled();expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([20000,39000])('slow attestation receives an independent request deadline (%i ms)', async delay => {
    vi.useFakeTimers();
    state.token.mockImplementationOnce(() => new Promise(resolve =>
      setTimeout(() => resolve({token:'fresh-synthetic'}), delay)));
    fetchMock.mockImplementationOnce(() => new Promise(resolve =>
      setTimeout(() => resolve(page(['ready'])), 12000)));
    const result=readSessionDirectory('alice').then(ids=>({ids}),error=>({error:error.message}));
    await vi.advanceTimersByTimeAsync(delay);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(12000);
    await expect(result).resolves.toEqual({ids:['ready']});
  });
  it('bounds stalled token acquisition and never dispatches a late token', async () => {
    vi.useFakeTimers();
    let late;
    state.token.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve;}));
    const result=readSessionDirectory('alice').then(ids=>({ids}),error=>({error:error.message}));
    await vi.advanceTimersByTimeAsync(45000);
    await expect(result).resolves.toEqual({error:'session-directory-unavailable'});
    late({token:'late-synthetic'});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('settles immediately on cancellation while credentials are pending', async () => {
    vi.useFakeTimers();
    let late;
    state.token.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve;}));
    const controller=new AbortController();
    const result=readSessionDirectory('alice',{signal:controller.signal})
      .then(ids=>({ids}),error=>({error:error.message}));
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await expect(result).resolves.toEqual({error:'session-directory-unavailable'});
    late({token:'late-synthetic'});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('preserves the 15s request deadline even when transport ignores abort',async()=>{
    vi.useFakeTimers();
    let late;
    fetchMock.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve;}));
    const result=readSessionDirectory('alice').then(ids=>({ids}),error=>({error:error.message}));
    await vi.advanceTimersByTimeAsync(15000);
    await expect(result).resolves.toEqual({error:'session-directory-unavailable'});
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    late(page(['late']));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('includes a stalled response body in the request deadline and never exposes a late page',async()=>{
    vi.useFakeTimers();
    let late;
    fetchMock.mockResolvedValueOnce({status:200,json:()=>new Promise(resolve=>{late=resolve;})});
    const result=readSessionDirectory('alice').then(ids=>({ids}),error=>({error:error.message}));
    await vi.advanceTimersByTimeAsync(15000);
    await expect(result).resolves.toEqual({error:'session-directory-unavailable'});
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    late({ids:['late'],nextAfter:null});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects owner replacement even with the same UID during token acquisition', async () => {
    state.token.mockImplementationOnce(async()=>{state.auth.currentUser={...state.user};return {token:'synthetic'};});
    await expect(readSessionDirectory('alice')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    {ids:['b','a'],nextAfter:null},{ids:['a','a'],nextAfter:null},
    {ids:['../x'],nextAfter:null},{ids:[],nextAfter:'a'},
    {ids:['a'],nextAfter:'b'},{ids:['a'],nextAfter:null,extra:true}
  ])('rejects malformed page %j', async body => {
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>body});
    await expect(readSessionDirectory('alice')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('rejects repeated cursor and never returns partial history on failed second page', async () => {
    fetchMock.mockResolvedValueOnce(page(['a'],'a')).mockResolvedValueOnce(page(['a']));
    await expect(readSessionDirectory('alice')).rejects.toThrow();
    fetchMock.mockClear().mockResolvedValueOnce(page(['a'],'a'))
      .mockResolvedValueOnce({status:429,json:async()=>({error:'resource-exhausted'})});
    await expect(readSessionDirectory('alice')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('accepts 128 IDs per page and rejects oversized pages without partial delivery', async()=>{
    expect(SESSION_DIRECTORY_PAGE_SIZE).toBe(128);
    const ids=Array.from({length:128},(_,i)=>'p'+String(i).padStart(3,'0'));
    fetchMock.mockResolvedValueOnce(page(ids,ids.at(-1))).mockResolvedValueOnce(page(['q']));
    await expect(readSessionDirectory('alice')).resolves.toEqual([...ids,'q']);
    fetchMock.mockClear().mockResolvedValueOnce(page([...ids,'q']));
    await expect(readSessionDirectory('alice')).rejects.toThrow('session-directory-unavailable');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('bounds pages and fails closed rather than silently truncating history', async () => {
    let n=0;
    fetchMock.mockImplementation(async()=>{const id='p'+String(++n).padStart(3,'0');return page([id],id);});
    await expect(readSessionDirectory('alice')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(SESSION_DIRECTORY_MAX_PAGES);
  });
  it('does not return stale content after abort or owner change during response', async () => {
    const controller=new AbortController();
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>{controller.abort();return {ids:['a'],nextAfter:null};}});
    await expect(readSessionDirectory('alice',{signal:controller.signal})).rejects.toThrow();
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>{state.auth.currentUser={uid:'bob'};return {ids:['a'],nextAfter:null};}});
    await expect(readSessionDirectory('alice')).rejects.toThrow();
  });
});
