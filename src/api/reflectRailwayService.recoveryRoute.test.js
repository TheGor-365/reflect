import { beforeEach, afterEach, test, expect, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  idToken: vi.fn(async () => 'firebase-owner-id-token'),
  appCheckToken: vi.fn(async () => ({ token: 'consumable-app-check-token' }))
}));
vi.mock('../firebase/config', () => ({
  auth: { currentUser: { uid: 'synthetic-owner', getIdToken: mocks.idToken } },
  appCheckClient: { provider: 'isolated-staging' },
  stagingAppCheckEnabled: true,
  hostedAiEnabled: false
}));
vi.mock('firebase/app-check', () => ({ getLimitedUseToken: mocks.appCheckToken }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('VITE_ENABLE_REFLECT_RAILWAY_AI', 'true');
  vi.stubEnv('VITE_ENABLE_REFLECT_RAILWAY_PRECHECK', 'false');
  vi.stubEnv('VITE_ENABLE_REFLECT_AI_RECOVERY', 'true');
  vi.stubEnv('VITE_REFLECT_RAILWAY_AI_ORIGIN',
    'https://reflect-ai-api-staging.up.railway.app');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ownerTurn = {
  requestId: 'request-1234567890123456',
  message: 'Сохранённая реплика пользователя',
  consent: { granted: true, version: '2026-11-07', scope: 'one-message' },
  sessionId: 'session-eric-123',
  sourceTurnId: 'user-1234567890123456789',
  retryConfirmed: true
};

test('R8 recovery mode uses the new signed server-persisted route once; never legacy /reply', async () => {
  const fetchMock = vi.fn(async () => ({
    status: 200,
    json: async () => ({
      text: 'Синтетический ответ', model: 'grok-4.3',
      persistedByServer: true, sourceTurnId: ownerTurn.sourceTurnId
    })
  }));
  vi.stubGlobal('fetch', fetchMock);
  const { getRailwayAnalysis, railwayAiRecoveryEnabled } =
    await import('./reflectRailwayService');
  expect(railwayAiRecoveryEnabled).toBe(true);
  const result = await getRailwayAnalysis(ownerTurn);
  expect(result.persistedByServer).toBe(true);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('https://reflect-ai-api-staging.up.railway.app/v1/ai/reply-recovery');
  expect(options.method).toBe('POST');
  expect(options.credentials).toBe('omit');
  expect(options.headers.Authorization).toBe('Bearer firebase-owner-id-token');
  expect(options.headers['X-Firebase-AppCheck']).toBe('consumable-app-check-token');
  expect(JSON.parse(options.body)).toEqual(ownerTurn);
  expect(options.body).not.toMatch(/chatHistory|diary|profile|secretKey/);
});

test('R7 without recovery flag keeps unchanged legacy endpoint and payload', async () => {
  vi.stubEnv('VITE_ENABLE_REFLECT_AI_RECOVERY', 'false');
  const fetchMock = vi.fn(async () => ({
    status: 200, json: async () => ({ text: 'Legacy synthetic', model: 'grok-4.3' })
  }));
  vi.stubGlobal('fetch', fetchMock);
  const { getRailwayAnalysis, railwayAiRecoveryEnabled } =
    await import('./reflectRailwayService');
  expect(railwayAiRecoveryEnabled).toBe(false);
  await getRailwayAnalysis({ requestId: ownerTurn.requestId,
    message: ownerTurn.message, consent: ownerTurn.consent });
  expect(fetchMock.mock.calls[0][0])
    .toBe('https://reflect-ai-api-staging.up.railway.app/v1/ai/reply');
});

test('R8 new route never silently retries a rejected or unknown paid attempt', async () => {
  const fetchMock = vi.fn(async () => ({
    status: 409, json: async () => ({ error: 'already-exists' })
  }));
  vi.stubGlobal('fetch', fetchMock);
  const { getRailwayAnalysis } = await import('./reflectRailwayService');
  await expect(getRailwayAnalysis(ownerTurn)).rejects.toThrow('ai-request-not-completed');
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls[0][0]).toContain('/v1/ai/reply-recovery');
});

test('signed free attempt-status is isolated from any reply generation path', async () => {
  const fetchMock = vi.fn(async () => ({
    status: 200, json: async () => ({
      status: 'not_tracked', billedPossible: true, canRetry: true,
      sessionId: ownerTurn.sessionId, sourceTurnId: ownerTurn.sourceTurnId
    })
  }));
  vi.stubGlobal('fetch', fetchMock);
  const { readRailwayTurnStatus } = await import('./reflectRailwayService');
  const status = await readRailwayTurnStatus(
    ownerTurn.sessionId, ownerTurn.sourceTurnId
  );
  expect(status.status).toBe('not_tracked');
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toContain('/v1/ai/attempt-status');
  expect(JSON.parse(options.body)).toEqual({
    sessionId: ownerTurn.sessionId, sourceTurnId: ownerTurn.sourceTurnId
  });
  expect(options.body).not.toContain(ownerTurn.message);
});


test('C1 paid Railway reply refuses wrong owner before tokens', async () => {
  const {getRailwayAnalysis}=await import('./reflectRailwayService');
  const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
  await expect(getRailwayAnalysis(ownerTurn,{expectedOwner:'other-owner'})).rejects.toThrow('unauthenticated');
  expect(mocks.idToken).not.toHaveBeenCalled();
  expect(mocks.appCheckToken).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('C1 Railway admission closes during token acquisition before paid dispatch',async()=>{
  const {getRailwayAnalysis}=await import('./reflectRailwayService');
  let open=true;
  mocks.appCheckToken.mockImplementationOnce(async()=>{open=false;return {token:'synthetic'};});
  const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
  await expect(getRailwayAnalysis(ownerTurn,{expectedOwner:'synthetic-owner',assertCurrent:()=>{
    if(!open)throw Error('account-admission-blocked');
  }})).rejects.toThrow('account-admission-blocked');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('C1 Railway admission closure after dispatch discards result without replay',async()=>{
  const {getRailwayAnalysis}=await import('./reflectRailwayService');
  let open=true;
  const fetchMock=vi.fn().mockResolvedValue({status:200,json:async()=>{
    open=false;return {text:'synthetic',model:'grok-4.3'};
  }});vi.stubGlobal('fetch',fetchMock);
  await expect(getRailwayAnalysis(ownerTurn,{expectedOwner:'synthetic-owner',assertCurrent:()=>{
    if(!open)throw Error('account-admission-blocked');
  }})).rejects.toThrow('account-admission-blocked');
  expect(fetchMock).toHaveBeenCalledOnce();
});

test('C1 status rejects wrong expected owner before tokens',async()=>{
  const {readRailwayTurnStatus}=await import('./reflectRailwayService');
  const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
  await expect(readRailwayTurnStatus(ownerTurn.sessionId,ownerTurn.sourceTurnId,{expectedOwner:'other-owner'})).rejects.toThrow('unauthenticated');
  expect(mocks.idToken).not.toHaveBeenCalled();
  expect(mocks.appCheckToken).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});
test('C1 status closure during token acquisition prevents dispatch',async()=>{
  const {readRailwayTurnStatus}=await import('./reflectRailwayService');
  let open=true;
  mocks.appCheckToken.mockImplementationOnce(async()=>{open=false;return {token:'synthetic'};});
  const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
  await expect(readRailwayTurnStatus(ownerTurn.sessionId,ownerTurn.sourceTurnId,{expectedOwner:'synthetic-owner',assertCurrent:()=>{
    if(!open)throw Error('account-admission-blocked');
  }})).rejects.toThrow('account-admission-blocked');
  expect(fetchMock).not.toHaveBeenCalled();
});
test('C1 status closure after dispatch discards receipt without retry',async()=>{
  const {readRailwayTurnStatus}=await import('./reflectRailwayService');
  let open=true;
  const fetchMock=vi.fn().mockResolvedValue({status:200,json:async()=>{
    open=false;return {status:'not_tracked',billedPossible:true,canRetry:true,
      sessionId:ownerTurn.sessionId,sourceTurnId:ownerTurn.sourceTurnId};
  }});vi.stubGlobal('fetch',fetchMock);
  await expect(readRailwayTurnStatus(ownerTurn.sessionId,ownerTurn.sourceTurnId,{expectedOwner:'synthetic-owner',assertCurrent:()=>{
    if(!open)throw Error('account-admission-blocked');
  }})).rejects.toThrow('account-admission-blocked');
  expect(fetchMock).toHaveBeenCalledOnce();
});

test('A4 signed reply exposes only known capacity categories, never automatic retry',async()=>{
 const {getRailwayAnalysis}=await import('./reflectRailwayService');
 const {AI_CAPACITY_CODES}=await import('./aiCapacityErrors');
 for(const code of [...AI_CAPACITY_CODES,'PRIVATE_BALANCE']){
  const fetchMock=vi.fn().mockResolvedValue({status:429,json:async()=>({error:code,private:'never display'})});
  vi.stubGlobal('fetch',fetchMock);
  await expect(getRailwayAnalysis(ownerTurn)).rejects.toThrow(code==='PRIVATE_BALANCE'?'ai-request-not-completed':code);
  expect(fetchMock).toHaveBeenCalledOnce();
 }
});

test('A5 free status denies legacy or ambiguous retry claims without verified settlement',async()=>{
 const {readRailwayTurnStatus}=await import('./reflectRailwayService');
 for(const settlement of [undefined,'unknown','forged','settled','not-dispatched']){
  const fetchMock=vi.fn().mockResolvedValue({status:200,json:async()=>({
   sessionId:ownerTurn.sessionId,sourceTurnId:ownerTurn.sourceTurnId,
   status:'failed_after_provider',billedPossible:true,canRetry:true,settlement
  })});
  vi.stubGlobal('fetch',fetchMock);
  const state=await readRailwayTurnStatus(ownerTurn.sessionId,ownerTurn.sourceTurnId);
  expect(state.canRetry).toBe(['settled','not-dispatched'].includes(settlement));
  expect(state.settlement).toBe(['settled','not-dispatched'].includes(settlement)?settlement:'unknown');
  expect(fetchMock).toHaveBeenCalledOnce();
 }
});


test('A6 free execution projection verifies exact visible answer and strips untrusted data',async()=>{
 const {webcrypto,createHash}=await import('node:crypto');
 vi.stubGlobal('crypto',webcrypto);
 const message={role:'assistant',id:'assistant-'+ownerTurn.requestId,sourceTurnId:ownerTurn.sourceTurnId,content:'Сохранённый ответ'};
 const identity={version:'reflect.execution-identity.v1',author:'ai',model:'grok-4.3',
  promptVersion:'reflect.interaction.v1',settingsVersion:1,policyVersion:'reflect.interaction-modes.v1',
  taskRole:'conversation',selection:'inherited',reasonCode:'account-or-safe-default',method:'reflection',
  effectiveSettings:{responseDepth:'balanced',responseTone:'analytical',interactionMode:'reflection',assistantRole:'companion',
   empathyLevel:'balanced',addressForm:'vy',askClarifyingQuestions:true,recommendationsEnabled:false,recommendationFrequency:'rare'}};
 const base={status:'persisted_reply',billedPossible:true,canRetry:false,sessionId:ownerTurn.sessionId,
  sourceTurnId:message.sourceTurnId,requestId:ownerTurn.requestId,assistantTurnId:message.id,
  assistantContentSha256:createHash('sha256').update(message.content,'utf8').digest('hex'),executionIdentity:identity};
 let result=base;
 const fetchMock=vi.fn(async()=>({status:200,json:async()=>result}));vi.stubGlobal('fetch',fetchMock);
 const {readRailwayReplyIdentity,readRailwayTurnStatus}=await import('./reflectRailwayService');
 expect(await readRailwayReplyIdentity(ownerTurn.sessionId,message)).toEqual(identity);
 expect(fetchMock).toHaveBeenCalledOnce();
 expect(fetchMock.mock.calls[0][0]).toContain('/v1/ai/attempt-status');
 expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({sessionId:ownerTurn.sessionId,sourceTurnId:message.sourceTurnId,includeExecutionIdentity:true});
 expect((await readRailwayTurnStatus(ownerTurn.sessionId,message.sourceTurnId)).executionIdentity).toBeUndefined();
 expect(await readRailwayReplyIdentity(ownerTurn.sessionId,{...message,content:'Подмена'})).toBeNull();
 for(const invalid of [{...base,assistantTurnId:'assistant-other-12345678'},
  {...base,executionIdentity:{...identity,extra:'private'}},
  {...base,executionIdentity:{...identity,effectiveSettings:{...identity.effectiveSettings,assistantRole:'unknown'}}},
  {...base,executionIdentity:undefined}]){
  result=invalid;
  expect(await readRailwayReplyIdentity(ownerTurn.sessionId,message)).toBeNull();
 }
 result=base;
 const instructor={...identity,policyVersion:'reflect.goal-instructor.v1',taskRole:'goal-instructor',
  selection:'goal-review',reasonCode:'authorized-goal-review',method:null,effectiveSettings:{addressForm:'ty'}};
 result={...base,executionIdentity:instructor};
 expect(await readRailwayReplyIdentity(ownerTurn.sessionId,message)).toEqual(instructor);
 const auto={...identity,selection:'auto',method:'support',reasonCode:'listen-only',
  routingVersion:'reflect.semantic-router.v1',candidates:['support','companion'],
  effectiveSettings:{...identity.effectiveSettings,interactionMode:'support'}};
 result={...base,executionIdentity:auto};
 expect(await readRailwayReplyIdentity(ownerTurn.sessionId,message)).toEqual(auto);
 for(const invalid of [{...auto,candidates:['coach','support']},{...auto,reasonCode:'private text'},
  {...auto,routingVersion:'unknown'},{...auto,selection:'manual'}]){
  result={...base,executionIdentity:invalid};
  expect(await readRailwayReplyIdentity(ownerTurn.sessionId,message)).toBeNull();
 }
});
