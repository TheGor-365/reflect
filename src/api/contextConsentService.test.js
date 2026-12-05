import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  auth: { currentUser: null }, token: vi.fn(), appCheck: {}
}));
vi.mock('../firebase/config', () => ({
  auth: state.auth, appCheckClient: state.appCheck,
  hostedAiEnabled: false, stagingAppCheckEnabled: true
}));
vi.mock('firebase/app-check', () => ({ getLimitedUseToken: state.token }));

let principal, fetchMock, requestContextConsent;
const command = {action:'revoke',grantId:'synthetic-grant'};
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('VITE_ENABLE_REFLECT_CONTEXT_CONSENT','true');
  vi.stubEnv('VITE_REFLECT_RAILWAY_AI_ORIGIN','https://reflect-ai-api-staging.up.railway.app');
  vi.stubEnv('VITE_AI_STAGING_PROJECT_ID','reflect-ai-staging');
  principal = {uid:'ownerA',getIdToken:vi.fn().mockResolvedValue('synthetic-id')};
  state.auth.currentUser = principal;
  state.token.mockResolvedValue({token:'synthetic-attestation'});
  fetchMock=vi.fn().mockResolvedValue({status:200,json:async()=>({status:'revoked'})});
  vi.stubGlobal('fetch',fetchMock);
  ({requestContextConsent}=await import('./contextConsentService'));
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe('C1 context consent transport admission (mocked)',()=>{
  it('rejects wrong expected owner before requesting tokens', async()=>{
    await expect(requestContextConsent(command,{expectedOwner:'ownerB'}))
      .rejects.toThrow('unauthenticated');
    expect(principal.getIdToken).not.toHaveBeenCalled();
    expect(state.token).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('closed admission prevents token acquisition and dispatch', async()=>{
    await expect(requestContextConsent(command,{expectedOwner:'ownerA',assertCurrent:()=>{
      throw Error('account-admission-blocked');
    }})).rejects.toThrow('account-admission-blocked');
    expect(principal.getIdToken).not.toHaveBeenCalled();
    expect(state.token).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('closing during token acquisition prevents dispatch', async()=>{
    let open=true;
    state.token.mockImplementationOnce(async()=>{open=false;return {token:'synthetic-attestation'};});
    await expect(requestContextConsent(command,{expectedOwner:'ownerA',assertCurrent:()=>{
      if(!open)throw Error('account-admission-blocked');
    }})).rejects.toThrow('account-admission-blocked');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('principal replacement during token acquisition prevents dispatch even for same UID',async()=>{
    state.token.mockImplementationOnce(async()=>{
      state.auth.currentUser={...principal};
      return {token:'synthetic-attestation'};
    });
    await expect(requestContextConsent(command,{expectedOwner:'ownerA'})).rejects.toThrow('unauthenticated');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('sends only exact consent command, never local owner or guard fields',async()=>{
    await expect(requestContextConsent(command,{expectedOwner:'ownerA',assertCurrent:()=>{}}))
      .resolves.toEqual({status:'revoked'});
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url,options]=fetchMock.mock.lastCall;
    expect(url).toBe('https://reflect-ai-api-staging.up.railway.app/v1/privacy/context-consent');
    expect(JSON.parse(options.body)).toEqual(command);
    expect(options.headers.Authorization).toBe('Bearer synthetic-id');
    expect(options.headers['X-Firebase-AppCheck']).toBe('synthetic-attestation');
  });
  it('closure after dispatch gives ambiguous failure without replay',async()=>{
    let open=true;
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>{open=false;return {status:'revoked'};}});
    await expect(requestContextConsent(command,{expectedOwner:'ownerA',assertCurrent:()=>{
      if(!open)throw Error('account-admission-blocked');
    }})).rejects.toThrow('consent-unavailable');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
