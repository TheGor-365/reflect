import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state=vi.hoisted(()=>({auth:{currentUser:null},token:vi.fn(),appCheck:{}}));
vi.mock('../firebase/config',()=>({
  auth:state.auth,appCheckClient:state.appCheck,
  hostedAiEnabled:false,stagingAppCheckEnabled:true
}));
vi.mock('firebase/app-check',()=>({getLimitedUseToken:state.token}));
vi.mock('./contextConsentService',()=>({
  contextConsentUiEnabled:true,CONTEXT_SCOPE:'session-turns'
}));
vi.mock('./reflectRailwayService',()=>({railwayAiRecoveryEnabled:true}));

const grantId='synthetic-grant-00001', sourceId='synthetic-session', requestId='synthetic-request-0001';
const scope='session-turns', message='Synthetic question', text='Synthetic excerpt';
const totalBytes=new TextEncoder().encode(text).length;
const turn={role:'user',content:text,truncated:false,untrustedSource:true};
const contextPayload={grantId,sourceId,scope};
const memoryPayload={grantId,sourceId,requestId,message};
const contextResult={sourceId,scope,disclosureRequired:true,providerDispatchAllowed:false,
  previewHash:'a'.repeat(64),turns:[turn],totalBytes,sourceTurnCount:1,truncated:false};
const memoryResult={sourceId,requestId,scope,disclosureRequired:true,providerDispatchAllowed:false,
  approvalDigest:'b'.repeat(64),turns:[{...turn,sourceTurnId:'synthetic-turn'}],totalBytes,truncated:false};
let principal,fetchMock,context,session;
beforeEach(async()=>{
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('VITE_ENABLE_REFLECT_CONTEXT_PREVIEW','true');
  vi.stubEnv('VITE_ENABLE_REFLECT_SESSION_MEMORY_PREVIEW','true');
  vi.stubEnv('VITE_REFLECT_RAILWAY_AI_ORIGIN','https://reflect-ai-api-staging.up.railway.app');
  vi.stubEnv('VITE_AI_STAGING_PROJECT_ID','reflect-ai-staging');
  principal={uid:'ownerA',getIdToken:vi.fn().mockResolvedValue('synthetic-id')};
  state.auth.currentUser=principal;
  state.token.mockReset().mockResolvedValue({token:'synthetic-attestation'});
  fetchMock=vi.fn();
  vi.stubGlobal('fetch',fetchMock);
  ({requestContextPreview:context}=await import('./contextPreviewService'));
  ({requestSessionMemoryPreview:session}=await import('./sessionMemoryPreviewService'));
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe.each(['context','session'])('C1 %s preview admission (mocked)',kind=>{
  const call=options=>kind==='context'?context(contextPayload,options):session(memoryPayload,options);
  const result=()=>kind==='context'?contextResult:memoryResult;
  it('wrong owner never requests tokens or dispatches',async()=>{
    await expect(call({expectedOwner:'ownerB'})).rejects.toThrow('unauthenticated');
    expect(principal.getIdToken).not.toHaveBeenCalled();
    expect(state.token).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('closed admission during token acquisition prevents dispatch',async()=>{
    let open=true;
    state.token.mockImplementationOnce(async()=>{open=false;return {token:'synthetic-attestation'};});
    await expect(call({expectedOwner:'ownerA',assertCurrent:()=>{
      if(!open)throw Error('account-admission-blocked');
    }})).rejects.toThrow('account-admission-blocked');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('replacement of same-UID principal during tokens prevents dispatch',async()=>{
    state.token.mockImplementationOnce(async()=>{
      state.auth.currentUser={...principal};return {token:'synthetic-attestation'};
    });
    await expect(call({expectedOwner:'ownerA'})).rejects.toThrow('unauthenticated');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('closed admission after dispatch discards body without replay',async()=>{
    let open=true;
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>{open=false;return result();}});
    await expect(call({expectedOwner:'ownerA',assertCurrent:()=>{
      if(!open)throw Error('account-admission-blocked');
    }})).rejects.toThrow('preview-unavailable');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('valid request preserves exact payload without owner or guard fields',async()=>{
    fetchMock.mockResolvedValueOnce({status:200,json:async()=>result()});
    const value=await call({expectedOwner:'ownerA',assertCurrent:()=>{}});
    expect(value.turns[0].content).toBe(text);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url,options]=fetchMock.mock.lastCall;
    expect(url).toBe('https://reflect-ai-api-staging.up.railway.app'+
      (kind==='context'?'/v1/privacy/context-preview':'/v1/ai/session-memory-preview'));
    expect(JSON.parse(options.body)).toEqual(kind==='context'?contextPayload:{...memoryPayload,scope});
    expect(options.headers.Authorization).toBe('Bearer synthetic-id');
    expect(options.headers['X-Firebase-AppCheck']).toBe('synthetic-attestation');
  });
});
