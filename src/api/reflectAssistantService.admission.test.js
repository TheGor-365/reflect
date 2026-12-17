import { beforeEach, afterEach, expect, test, vi } from 'vitest';

const mocks=vi.hoisted(()=>({auth:{currentUser:null},callable:vi.fn(),invoke:vi.fn(),railway:vi.fn()}));
vi.mock('../firebase/config',()=>({auth:mocks.auth,aiFunctions:{synthetic:true},hostedAiEnabled:true}));
vi.mock('firebase/functions',()=>({httpsCallable:mocks.callable}));
vi.mock('./reflectRailwayService',()=>({railwayAiEnabled:false,railwayAiRecoveryEnabled:false,getRailwayAnalysis:mocks.railway}));
import { getAnalysisFromAI } from './reflectAssistantService';
const message='Synthetic message', requestId='synthetic-request-0001';
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.auth.currentUser={uid:'ownerA'};
  mocks.callable.mockReturnValue(mocks.invoke);
  mocks.invoke.mockResolvedValue({data:{text:'Synthetic response',model:'grok-4.3'}});
});
afterEach(()=>vi.clearAllMocks());

test('C1 hosted callable wrong owner never reaches SDK',async()=>{
  await expect(getAnalysisFromAI(message,requestId,null,{expectedOwner:'ownerB'})).rejects.toThrow('unauthenticated');
  expect(mocks.callable).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});
test('C1 hosted callable closure before invoke blocks SDK call',async()=>{
  let open=true;
  mocks.callable.mockImplementationOnce(()=>{open=false;return mocks.invoke;});
  await expect(getAnalysisFromAI(message,requestId,null,{expectedOwner:'ownerA',assertCurrent:()=>{
    if(!open)throw Error('account-admission-blocked');
  }})).rejects.toThrow('account-admission-blocked');
  expect(mocks.invoke).not.toHaveBeenCalled();
});
test('C1 hosted callable stale response is suppressed after SDK invocation, no fallback',async()=>{
  mocks.invoke.mockImplementationOnce(async()=>{
    mocks.auth.currentUser={uid:'ownerA'};
    return {data:{text:'Synthetic response',model:'grok-4.3'}};
  });
  await expect(getAnalysisFromAI(message,requestId,null,{expectedOwner:'ownerA'})).rejects.toThrow('unauthenticated');
  expect(mocks.invoke).toHaveBeenCalledOnce();
  expect(mocks.railway).not.toHaveBeenCalled();
});
test('C1 hosted callable preserves exact one-message body and limited-use App Check',async()=>{
  await expect(getAnalysisFromAI(message,requestId,null,{expectedOwner:'ownerA'})).resolves.toMatchObject({response:'Synthetic response',persistedByServer:false});
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith({message,requestId,consent:{granted:true,version:'2026-11-07',scope:'one-message'}});
  expect(mocks.callable.mock.lastCall[1]).toBe('reflectAiReply');
  expect(mocks.callable.mock.lastCall[2]).toEqual({timeout:45000,limitedUseAppCheckTokens:true});
  expect(mocks.railway).not.toHaveBeenCalled();
});
